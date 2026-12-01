import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { harness } from './harness.mjs'

async function signIn(context, h, email) {
  const session = (await h.signIn(email)).split('; ')[0]
  const at = session.indexOf('=')
  await context.addCookies([{ name: session.slice(0, at), value: session.slice(at + 1), url: h.origin, httpOnly: true, secure: true }])
  return session
}

async function switchAccount(page, h, email) {
  assert.equal((await h.raw('/auth/magic-link', { body: { email, returnTo: '/app' } })).status, 202)
  const mail = h.mails.findLast(message => [message.to].flat().includes(email))
  const link = new URL(mail.text.match(/https:\/\/\S+/)[0])
  const confirmed = await page.request.post(`${h.origin}/auth/confirm`, {
    headers: { origin: h.origin }, data: { token: link.searchParams.get('token') }, maxRedirects: 0,
  })
  assert.equal(confirmed.status(), 303)
  assert.ok(!(await page.context().cookies(h.origin)).some(cookie => cookie.name.startsWith('gasket-offline-')), 'signing into a new session clears both enrollment cookies')
}

async function enroll(page, h, name) {
  await page.goto(`${h.origin}/app/settings/devices`)
  await page.getByRole('heading', { name: 'Devices' }).waitFor()
  await page.getByLabel('Device name').fill(name)
  const response = page.waitForResponse(res => res.url().endsWith('/api/gasket/offline/enroll'))
  await page.getByRole('button', { name: 'Enroll this browser' }).click()
  const enrolled = await response
  assert.equal(enrolled.status(), 200)
  await page.getByRole('cell', { name: new RegExp(name) }).waitFor()
  return (await page.context().cookies(h.origin)).find(cookie => cookie.name.startsWith('gasket-offline-binding_')).value
}

async function download(page, h, work) {
  await page.goto(`${h.origin}/app/work/${work}`)
  const response = page.waitForResponse(res => res.url().endsWith('/api/gasket/offline/download'))
  await page.getByRole('button', { name: 'Download for offline' }).click()
  const downloaded = await response
  assert.equal(downloaded.status(), 200)
  const pack = await downloaded.json()
  await page.getByText(/Downloaded to this browser\. Expires/).waitFor()
  await page.getByRole('link', { name: 'Open offline work' }).click()
  try { await page.getByText('Ready for offline edits.').waitFor({ timeout: 8000 }) }
  catch (error) { throw new Error(`Offline library at ${new URL(page.url()).pathname}: ${await page.locator('body').innerText()}`, { cause: error }) }
  return pack
}

async function edit(page, text) {
  const step = page.getByRole('group', { name: 'Inspect the guard' })
  await step.getByLabel('Result').selectOption('pass')
  await step.getByLabel('Note').fill(text)
  await page.getByRole('button', { name: 'Save checklist edits' }).click()
  await page.getByText('Edits saved on this browser. Waiting to sync.').waitFor()
}

function upload(page, pack, note) {
  return page.evaluate(async ({ id, note }) => {
    const response = await fetch('/api/gasket/offline/sync', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ download: id, outcome: ['pass', '', ''], value: ['', '', ''], note: [note, '', ''] }),
    })
    return { status: response.status, body: await response.json() }
  }, { id: pack.id, note })
}

const savedDownloads = page => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('gasket-offline-work:')).length)
const launchBrowser = () => chromium.launch({
  headless: true, ...(process.env.GASKET_CHROMIUM ? { executablePath: process.env.GASKET_CHROMIUM } : {}),
  args: ['--no-sandbox', '--ignore-certificate-errors'],
})

export async function offlineWorkJourney() {
  const h = await harness({ clockOffset: 0 })
  let browser
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Offline maintenance', timezone: 'UTC' })
    const email = 'offline-maintainer@example.test'
    const peerEmail = 'offline-peer@example.test'
    const maintainer = (await h.api('access.give', owner, { name: 'Field maintainer', email, role: 'maintainer' })).id
    const peer = (await h.api('access.give', owner, { name: 'Field peer', email: peerEmail, role: 'maintainer' })).id
    const { id: asset } = await h.api('asset.create', owner, { tag: 'GUARD-1', name: 'Guard', location: 'Plant' })
    await h.api('meter.create', owner, { asset, name: 'Guard clearance', unit: 'mm', kind: 'gauge' })
    const checklist = (await h.api('checklist.create', owner, { name: 'Guard inspection', items: ['Inspect the guard', 'Describe the guard | text | when step 1 is pass', 'Measure clearance | number mm 1..10 | when step 1 is pass | meter Guard clearance'] })).id
    const template = (await h.api('template.save', owner, { name: 'Guard template', title: 'Guard work', instructions: 'Isolate the drive before inspection.', checklist })).id
    const create = async (title, assignee) => (await h.api('workorder.create', owner, { template, title, asset, assignee, due: (await h.api('me', owner)).today })).id
    const shared = await create('Shared tablet inspection', maintainer)
    const safe = await create('Active tablet inspection', maintainer)
    const lost = await create('Lost tablet inspection', peer)
    const detail = id => h.api(`work/${id}`, owner)

    browser = await launchBrowser()
    const a = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 900 } })
    const b = await browser.newContext({ ignoreHTTPSErrors: true })
    const firstSession = await signIn(a, h, email)
    const secondSession = await signIn(b, h, email)
    const one = await a.newPage(), two = await b.newPage()
    await enroll(one, h, 'Shared tablet')
    const activeDevice = await enroll(two, h, 'Active tablet')
    const ownerPage = await h.raw('/app/settings/devices', { cookie: owner })
    assert.equal(ownerPage.status, 200)
    assert.match(await ownerPage.text(), /Shared tablet/)
    assert.equal((await h.raw('/api/gasket/offline/device', { cookie: firstSession })).status, 403, 'a native session alone is not device proof')
    assert.equal((await h.raw('/api/gasket/offline/download', { body: { workOrder: shared } })).status, 401)

    const sharedPack = await download(one, h, shared)
    const activePack = await download(two, h, safe)
    assert.equal((await upload(two, sharedPack, 'Attempt from a second browser')).status, 404, 'even the same person cannot upload another browser’s download')
    const expiry = await two.locator('time').getAttribute('datetime')
    assert.equal(Date.parse(expiry), activePack.expiresAt)
    assert.equal(activePack.expiresAt - activePack.downloadedAt, 24 * 3_600_000)
    const cookies = (await b.cookies(h.origin)).filter(cookie => cookie.name.startsWith('gasket-offline-'))
    assert.equal(cookies.length, 2)
    assert.ok(cookies.every(cookie => cookie.expires * 1000 >= activePack.expiresAt), 'closing the browser does not shorten the displayed lease')

    await a.setOffline(true)
    await one.reload()
    await one.getByText('Isolate the drive before inspection.').waitFor()
    await edit(one, 'Private unsynced shared-tablet note')
    await one.reload()
    assert.equal(await one.getByRole('group', { name: 'Inspect the guard' }).getByLabel('Note').inputValue(), 'Private unsynced shared-tablet note')
    await one.close()
    await a.setOffline(false)
    const settings = await a.newPage()
    await settings.goto(`${h.origin}/app/settings/devices`)
    await settings.getByRole('button', { name: 'Sign out of this browser' }).click()
    await settings.waitForURL('**/signin')
    assert.equal(await savedDownloads(settings), 0)
    assert.equal((await detail(shared)).items[0].result, null)

    const lostSession = await signIn(a, h, peerEmail)
    await settings.goto(`${h.origin}/offline-work.html`)
    await settings.getByText('No work is downloaded to this browser.').waitFor()
    assert.equal(await settings.getByText('Private unsynced shared-tablet note').count(), 0)
    await h.api('workorder.results', lostSession, { workOrder: lost, outcome: ['pass', '', ''], value: ['', '', ''], note: ['Previously accepted work', '', ''] })
    const lostDevice = await enroll(settings, h, 'Lost tablet')
    const lostPack = await download(settings, h, lost)
    const peerSettings = await h.raw('/app/settings/devices', { cookie: lostSession })
    assert.doesNotMatch(await peerSettings.text(), /Active tablet/)
    assert.deepEqual(await h.api('offline.device.revoke', lostSession, { device: activeDevice }, 404), { error: 'offline_device_not_found' })
    const beforeLost = await detail(lost)

    await Promise.all([a.setOffline(true), b.setOffline(true)])
    await edit(settings, 'Queued on the lost browser')
    await two.getByRole('group', { name: 'Inspect the guard' }).getByLabel('Result').selectOption('pass')
    const capturedAt = Date.now() - 1000
    await two.clock.setFixedTime(capturedAt)
    await two.getByRole('group', { name: 'Measure clearance' }).getByLabel('Reading (mm)').fill('3.25')
    await edit(two, 'Accepted from the active browser')
    let sent
    await two.route('**/api/gasket/offline/sync', async route => {
      sent = route.request().postDataJSON()
      const response = await route.fetch()
      await route.abort()
      assert.equal(response.status(), 200)
    }, { times: 1 })
    const revoked = await h.submit('offline.device.revoke', owner, { device: lostDevice }, '/app/settings/devices')
    assert.equal(revoked.searchParams.has('error'), false)
    assert.equal((await h.raw('/app/settings/devices', { cookie: lostSession })).status, 303)
    assert.equal((await h.raw('/app/settings/devices', { cookie: secondSession })).status, 200)
    assert.equal(await savedDownloads(settings), 1, 'the isolated browser keeps its existing lease until reconnect or expiry')

    await Promise.all([a.setOffline(false), b.setOffline(false)])
    await settings.getByText(/Offline work locked/).waitFor()
    assert.equal(await settings.getByRole('heading', { name: /Lost tablet inspection/ }).count(), 0)
    assert.equal(await savedDownloads(settings), 0)
    assert.equal((await upload(settings, lostPack, 'Queued on the lost browser')).status, 401)
    await two.getByText(/Sync could not be confirmed/).waitFor()
    await b.setOffline(true)
    await two.reload()
    await two.getByText(/Waiting for the server to confirm these edits/).waitFor()
    const awaiting = two.getByRole('group', { name: 'Inspect the guard' }).getByLabel('Note')
    assert.equal(await awaiting.isEnabled(), false, 'the submitted draft stays locked until its receipt is recovered')
    assert.equal(await awaiting.inputValue(), 'Accepted from the active browser')
    const retried = two.waitForRequest('**/api/gasket/offline/sync')
    await b.setOffline(false)
    assert.deepEqual((await retried).postDataJSON(), sent)
    await two.getByText(/^Synced\./).waitFor()
    assert.equal((await detail(lost)).version, beforeLost.version)
    assert.deepEqual((await detail(lost)).items, beforeLost.items)
    const accepted = await detail(safe)
    assert.equal(accepted.items[0].result.note, 'Accepted from the active browser')
    assert.equal(accepted.version, activePack.version + 1)
    assert.equal(sent.capturedAt[2], String(capturedAt))
    const replay = await two.request.post(`${h.origin}/api/gasket/offline/sync`, {
      headers: { origin: h.origin }, data: sent,
    })
    assert.equal(replay.status(), 200)
    assert.deepEqual(await replay.json(), { id: safe, version: accepted.version })
    assert.deepEqual((await detail(safe)).readings.map(row => [row.value, row.taken_on]), [
      ['3.25', new Date(capturedAt).toISOString().slice(0, 16)],
    ])
    assert.equal((await detail(safe)).version, accepted.version, 'a retry does not write again')
    assert.equal((await upload(two, activePack, 'Different payload')).status, 409)
    const { rows } = await h.api('audit?action=workorder.results', owner)
    assert.deepEqual(rows.filter(row => row.subject === safe).map(row => JSON.parse(row.detail).door), ['sync'])

    await b.setOffline(true)
    await two.clock.setFixedTime(activePack.expiresAt + 1)
    await two.getByText('Expired downloads and their queued edits were cleared.').waitFor()
    assert.equal(await savedDownloads(two), 0)
    assert.equal((await detail(safe)).items[0].result.note, 'Accepted from the active browser')

    // Leave an old status check in flight while someone signs in and downloads
    // work in a second tab on the same browser.
    await b.setOffline(false)
    await two.clock.setFixedTime(Date.now())
    await download(two, h, shared)
    const statusStarted = Promise.withResolvers(), finishStatus = Promise.withResolvers()
    await two.route('**/api/gasket/offline/device', async route => {
      const response = await route.fetch()
      statusStarted.resolve(response.status())
      await finishStatus.promise
      await route.fulfill({ response })
    }, { times: 1 })
    await two.reload({ waitUntil: 'domcontentloaded' })
    try {
      const oldResponse = two.waitForResponse(res => res.url().endsWith('/api/gasket/offline/device'))
      assert.equal(await statusStarted.promise, 200)
      const next = await b.newPage()
      await switchAccount(next, h, peerEmail)
      await enroll(next, h, 'Reassigned shared tablet')
      await download(next, h, lost)
      finishStatus.resolve()
      await oldResponse
      await two.getByText(/Offline work locked/).waitFor()
      assert.equal(await savedDownloads(next), 1, 'the old tab must leave the newer enrollment’s download intact')
      assert.equal(await next.getByRole('heading', { name: /Lost tablet inspection/ }).isVisible(), true)
    } finally {
      finishStatus.resolve()
    }
    console.log('FIELD-010 browser enrollment, shared sign-out, reconnect lock, queued-upload refusal, active-device retry, visible expiry and account switching passed')
  } finally {
    await browser?.close()
    await h.close()
  }
}

export async function checklistConflictJourney() {
  const h = await harness({ clockOffset: 0 })
  let browser
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Checklist conflict plant', timezone: 'UTC' })
    const emails = ['assignee@example.test', 'collaborator@example.test']
    const [assignee, collaborator] = await Promise.all(emails.map((email, index) =>
      h.api('access.give', owner, { name: index === 0 ? 'Assignee' : 'Collaborator', email, role: 'maintainer' })))
    const { id: checklist } = await h.api('checklist.create', owner, { name: 'Seal inspection', items: ['Inspect the seal', 'Describe the seal | text'] })
    const { id: template } = await h.api('template.save', owner, { name: 'Seal template', title: 'Seal work', checklist })
    const { id: work } = await h.api('workorder.create', owner, {
      template, location: 'Plant', assignee: assignee.id, due: (await h.api('me', owner)).today,
    })
    await h.api('workorder.collaborate', owner, { workOrder: work, member: collaborator.id })
    const detail = () => h.api(`work/${work}`, owner)

    browser = await launchBrowser()
    const a = await browser.newContext({ ignoreHTTPSErrors: true })
    const b = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 900 } })
    const firstSession = await signIn(a, h, emails[0])
    await signIn(b, h, emails[1])
    const one = await a.newPage()
    let two = await b.newPage()
    await enroll(one, h, 'Assignee tablet')
    await enroll(two, h, 'Collaborator phone')
    const firstPack = await download(one, h, work)
    const secondPack = await download(two, h, work)
    assert.equal(firstPack.version, secondPack.version)
    const inspect = page => page.getByRole('group', { name: 'Inspect the seal' })
    const describe = page => page.getByRole('group', { name: 'Describe the seal' })
    const syncUrl = '**/api/gasket/offline/sync'
    const save = async page => {
      await page.getByRole('button', { name: 'Save checklist edits' }).click()
      await page.getByText('Edits saved on this browser. Waiting to sync.').waitFor()
    }
    const synced = page => page.getByText(/^Synced\./).waitFor()
    const conflictAt = version => two.getByText(`Compare the queued answers with work revision ${version}.`, { exact: false }).waitFor()
    const choose = (group, side) => group.getByRole('radio', { name: new RegExp(`^Keep ${side} answer`) }).check()
    const updateServer = note => h.api('workorder.results', firstSession, {
      workOrder: work, outcome: ['fail', ''], value: ['', ''], note: [note, ''],
    })

    await Promise.all([a.setOffline(true), b.setOffline(true)])
    await inspect(one).getByLabel('Result').selectOption('pass')
    await inspect(one).getByLabel('Note').fill('Assignee seal note')
    await describe(one).getByLabel('Answer').fill('Assignee description')
    await save(one)
    await inspect(two).getByLabel('Result').selectOption('attention')
    await inspect(two).getByLabel('Note').fill('Collaborator draft note')
    await describe(two).getByLabel('Answer').fill('Collaborator draft description')
    await save(two)
    await two.close()
    two = await b.newPage()
    await two.goto(`${h.origin}/offline-work.html`)
    assert.equal(await inspect(two).getByLabel('Note').inputValue(), 'Collaborator draft note')
    assert.equal(await describe(two).getByLabel('Answer').inputValue(), 'Collaborator draft description')

    await a.setOffline(false)
    await synced(one)
    const first = await detail()
    assert.equal(first.version, firstPack.version + 1)
    const refused = two.waitForResponse(response => response.url().endsWith('/offline/sync'))
    await b.setOffline(false)
    assert.equal((await refused).status(), 409)
    await conflictAt(first.version)
    await two.reload()
    await conflictAt(first.version)
    assert.match(await inspect(two).innerText(), /Keep queued answer\s+Needs attention\s+Collaborator draft note/)
    assert.match(await inspect(two).innerText(), /Keep server answer\s+Pass\s+Assignee seal note/)
    assert.match(await describe(two).innerText(), /Collaborator draft description[\s\S]+Assignee description/)
    assert.equal(await two.getByRole('radio', { checked: true }).count(), 0)
    assert.equal((await detail()).version, first.version)

    await choose(inspect(two), 'queued')
    await choose(describe(two), 'server')
    await updateServer('Newer server seal note')
    const revised = await detail()
    await two.getByRole('button', { name: 'Save resolution' }).click()
    await conflictAt(revised.version)
    assert.match(await inspect(two).innerText(), /Keep server answer\s+Fail\s+Newer server seal note/)
    assert.match(await inspect(two).innerText(), /Collaborator draft note/)
    assert.equal(await two.getByRole('radio', { checked: true }).count(), 0)
    assert.equal((await detail()).version, revised.version)

    await choose(inspect(two), 'queued')
    await choose(describe(two), 'server')
    let submitted
    await two.route(syncUrl, async route => {
      submitted = route.request().postDataJSON()
      const response = await route.fetch()
      await route.abort()
      assert.equal(response.status(), 200)
    }, { times: 1 })
    await two.getByRole('button', { name: 'Save resolution' }).click()
    await two.getByText(/Sync could not be confirmed/).waitFor()
    const accepted = await detail()
    assert.equal(accepted.version, revised.version + 1)
    assert.equal(accepted.items[0].result.outcome, 'attention')
    assert.equal(accepted.items[0].result.note, 'Collaborator draft note')
    assert.deepEqual(accepted.items[1].result, first.items[1].result, 'the server answer keeps its original attribution')
    assert.deepEqual(submitted.decisions, ['queued', 'server'])
    assert.equal(submitted.reviewedVersion, revised.version)
    const otherDevice = await one.request.post(`${h.origin}/api/gasket/offline/sync`, {
      headers: { origin: h.origin }, data: submitted,
    })
    assert.deepEqual([otherDevice.status(), await otherDevice.json()], [404, { error: 'offline_download_unavailable' }])
    const retried = two.waitForRequest(syncUrl)
    await two.reload()
    assert.deepEqual((await retried).postDataJSON(), submitted)
    await synced(two)
    assert.equal(await two.getByRole('heading', { name: 'Checklist conflict' }).count(), 0)
    assert.equal(await describe(two).getByLabel('Answer').inputValue(), 'Assignee description')
    assert.equal((await detail()).version, accepted.version, 'replaying after a lost reply does not write again')
    const { rows } = await h.api('audit?action=workorder.results', owner)
    const resolutionEvents = rows.filter(row => row.subject === work)
      .map(row => JSON.parse(row.detail)).filter(event => event.download === secondPack.id)
    assert.equal(resolutionEvents.length, 1)
    assert.deepEqual(resolutionEvents[0].recorded.map(answer => answer.item), [0])

    const serverPack = await download(two, h, work)
    await b.setOffline(true)
    await inspect(two).getByLabel('Note').fill('Another queued note')
    await save(two)
    await updateServer('Keep this server answer')
    const kept = await detail()
    await b.setOffline(false)
    await conflictAt(kept.version)
    await choose(inspect(two), 'server')
    const saved = two.waitForRequest(syncUrl)
    await two.getByRole('button', { name: 'Save resolution' }).click()
    const payload = (await saved).postDataJSON()
    await synced(two)
    for (const decisions of [payload.decisions, ['queued', '']]) {
      const response = await two.request.post(`${h.origin}/api/gasket/offline/sync`, {
        headers: { origin: h.origin }, data: { ...payload, decisions },
      })
      assert.deepEqual([response.status(), await response.json()], decisions === payload.decisions
        ? [200, { id: work, version: kept.version }]
        : [409, { error: 'offline_download_already_synced' }])
    }
    const final = await detail()
    assert.equal(final.version, kept.version)
    assert.deepEqual(final.items, kept.items, 'keeping every server answer adds no checklist write')
    const resolved = await h.api('audit?action=workorder.resolve', owner)
    assert.equal(resolved.rows.filter(row => JSON.parse(row.detail).download === serverPack.id).length, 1)

    const removedPack = await download(two, h, work)
    await h.api('workorder.collaborate', owner, { workOrder: work, member: collaborator.id, remove: 'yes' })
    for (const data of [payload, { download: removedPack.id, outcome: ['pass', ''], value: ['', ''], note: ['Removed collaborator', ''] }]) {
      const response = await two.request.post(`${h.origin}/api/gasket/offline/sync`, {
        headers: { origin: h.origin }, data,
      })
      assert.deepEqual([response.status(), await response.json()], [403, { error: 'not_your_work' }])
    }
    assert.deepEqual((await detail()).items, final.items, 'losing a work assignment prevents both comparison and receipt replay')
    console.log('FIELD-003 two offline browsers retained drafts, compared server revisions, and saved mixed and server-only resolutions exactly once')
  } finally {
    await browser?.close()
    await h.close()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await offlineWorkJourney()
  await checklistConflictJourney()
}
