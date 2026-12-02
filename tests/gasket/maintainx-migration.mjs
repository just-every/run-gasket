import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { file, harness } from './harness.mjs'

const filenames = {
  assets: 'assets.csv', parts: 'parts.csv', readings: 'meter-readings.csv', work: 'work-orders.csv',
  assetStatus: 'asset-status.csv', plans: 'maintenance-plans.json', users: 'user-details.json',
}
const expected = {
  asset: [97, 96, 1], part: [65, 64, 1], meter: [24, 24, 0], reading: [121, 120, 1],
  work: [244, 238, 6], member: [34, 29, 5], assetStatus: [14, 12, 2], plan: [13, 0, 13],
}
const seconds = start => Math.round(performance.now() - start) / 1000

export async function maintainxMigrationJourney() {
  const start = performance.now()
  const secret = () => randomBytes(32).toString('base64url')
  const h = await harness({
    vars: { OWNER_EMAIL: 'movein-owner@example.com', SESSION_SECRET: secret(), SETUP_TOKEN: secret() },
    clockInstant: Date.parse('2026-12-02T19:00:00Z'),
  })
  let browser
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'São Bento Packaging', timezone: 'America/Chicago' })
    const stages = { startup: seconds(start) }
    assert.equal((await h.api('members', owner)).filter(row => row.role === 'owner').length, 1)
    const mailsBefore = h.mails.length
    const files = Object.fromEntries(await Promise.all(Object.entries(filenames).map(async ([kind, name]) => [
      kind, file(name, await readFile(new URL(`fixtures/maintainx/${name}`, import.meta.url)), name.endsWith('.csv') ? 'text/csv' : 'application/json'),
    ])))
    files.sourceCurrency = 'USD'
    const countsOf = receipt => Object.fromEntries(Object.entries(receipt.entities).map(([kind, count]) =>
      [kind, [count.input, count.create + count.unchanged, count.notCarried]]))

    const listOnly = file('users.json', await readFile(new URL('fixtures/maintainx/users.json', import.meta.url)), 'application/json')
    const summary = await h.api('import.preview', owner, {assets: files.assets, users: listOnly})
    assert.deepEqual(summary.entities.member, {input: 34, create: 0, unchanged: 1, notCarried: 33})
    const previewStart = performance.now()
    const preview = await h.api('import.preview', owner, files)
    stages.preview = seconds(previewStart)
    assert.deepEqual(countsOf(preview), expected)
    assert.equal(preview.rejected.length, 29)
    assert.deepEqual(preview.entities.member, { input: 34, create: 28, unchanged: 1, notCarried: 5 })
    for (const [id, reason] of [
      ['asset:8001:row-98', /duplicate/], ['part:5099', /part number/], ['work:7291', /On Hold/], ['work:7292', /Canceled/],
      ['work:7293', /exactly one active/], ['work:7001', /exactly one active/], ['work:7029', /exactly one active/], ['member:9091', /membership/], ['member:9092', /prior organization visit/],
      ['member:9093', /phone-only/], ['member:9094', /access decision/], ['member:9095', /duplicate email/], ['plan:4013', /archived/],
    ]) assert.match(preview.rejected.find(row => row.sourceId === id)?.reason ?? '', reason, id)
    assert.ok(preview.attention.some(row => row.sourceId === 'work:7049' && row.field === 'Attachments' && /file bytes/.test(row.reason)))
    assert.ok(preview.attention.some(row => row.sourceId === 'work:7049' && row.field === 'Procedure Name'))
    assert.equal((await h.api('assets', owner)).length, 0)
    assert.equal((await h.api('members', owner)).length, 1)
    assert.equal((await h.api('imports', owner)).length, 0)
    assert.equal(h.mails.length, mailsBefore)

    const applyStart = performance.now()
    const apply = await h.api('import.apply', owner, { ...files, fingerprint: preview.fingerprint })
    let state = apply.state
    for (let attempt = 0; state === 'applying' && attempt < 40; attempt++)
      state = (await h.api('import.job', owner, { job: apply.job, action: 'resume' })).state
    assert.equal(state, 'completed')
    stages.apply = seconds(applyStart)
    assert.deepEqual(countsOf(apply), expected)
    assert.equal(h.mails.length, mailsBefore, 'the roster and work import send nothing')

    const checkStart = performance.now()
    const assets = await h.api('assets', owner)
    const parts = await h.api('parts', owner)
    const members = await h.api('members', owner)
    const work = await h.api('work?limit=100', owner)
    assert.deepEqual([assets.length, parts.length, members.length - 1, work.length], [96, 64, 28, 46])
    assert.equal(members.filter(row => row.role === 'maintainer' && row.status === 'active').length, 28)
    assert.equal((await h.api('schedules', owner)).length, 0)
    assert.equal((await h.api('notices', owner)).length, 0)
    const allDetails = await Promise.all(assets.map(row => h.api(`assets/${row.id}`, owner)))
    const allHistories = await Promise.all(assets.map(row => h.api(`assets/${row.id}/history`, owner)))
    assert.equal(allDetails.flatMap(row => row.meters).length, 24)
    assert.equal(allHistories.flatMap(row => row.events.filter(event => event.kind === 'reading')).length, 120)
    assert.equal(allHistories.flatMap(row => row.events.filter(event => event.kind === 'history')).length, 192)
    assert.equal(allHistories.flatMap(row => row.events.filter(event => event.kind === 'downtime')).length, 12)

    // Five source records with authoritative fields visible in Gasket's own read doors.
    const asset = assets.find(row => row.tag === '000001')
    const assetDetail = allDetails[assets.indexOf(asset)]
    const assetHistory = allHistories[assets.indexOf(asset)]
    assert.deepEqual([asset.name, asset.location, asset.serial, asset.category, asset.criticality],
      ['Prensa Nº 7 – São Bento', 'Building 2, bay 2', '00S00001', 'Packaging', 'critical'])
    assert.equal(assetDetail.notes, 'Guard marked “côté opérateur”.\n' + 'Recheck after sanitation; retain the original measurements. '.repeat(72).trimEnd() + '\nAtelier Nørd P-07 2019')
    const part = parts.find(row => row.number === '000001')
    assert.deepEqual([part.name, part.location, part.unit, part.onHand, part.minimum_milli, part.stock_value],
      ['Joint d’étanchéité – 30 mm', 'Crib A, bin 03', 'each', '3.125', 1500, 4000])
    const member = members.find(row => row.name === 'Noémie Martín')
    assert.deepEqual([member.email, member.role, member.status], ['technician01@example.com', 'maintainer', 'active'])
    assert.ok(!work.some(row => row.title === 'Inspecter la chaîne – entrée ①'))
    const assignee = members.find(row => row.email === 'technician02@example.com')
    const assignedAsset = assets.find(row => row.name === 'Filler 02')
    const order = work.find(row => row.title === 'Clean strainer #2')
    const orderDetail = await h.api(`work/${order.id}`, owner)
    assert.deepEqual([orderDetail.asset_id, orderDetail.assignee_id, orderDetail.created_by, orderDetail.created_at, orderDetail.due_date,
      orderDetail.status, orderDetail.priority, orderDetail.kind, orderDetail.description],
      [assignedAsset.id, assignee.id, assignee.id, Date.parse('2026-06-08T00:45:00Z'), '2026-06-09', 'open', 'normal', 'corrective',
        'Checked condition with the equipment stopped.'])
    const downtime = assetHistory.events.find(row => row.kind === 'downtime')
    assert.equal(downtime.at, Date.parse('2026-02-01T22:48:00Z'))
    assert.match(downtime.what, /Feb 1, 2026, 4:15 pm to Feb 1, 2026, 4:46 pm \(31 min\): Courroie rompue, arrêt contrôlé/)
    assert.equal(downtime.who, 'MaintainX: Noémie Martín')
    const reading = assetHistory.events.find(row => row.kind === 'reading' && row.what.includes('101.25'))
    assert.match(reading.what, /Apr 30, 2026, 6:30 pm/)
    assert.equal(reading.who, 'MaintainX: Noémie Martín')

    const historical = allHistories.flatMap(row => row.events).find(event => event.kind === 'history' && event.what.includes('#7049,'))
    assert.match(historical.what, /repeats Every 3 months · parts \$1234\.50, labor \$42\.00, other \$3\.25/)
    assert.equal(historical.who, 'MaintainX: Technician21 Alder')

    const replayStart = performance.now()
    const again = await h.api('import.preview', owner, files)
    assert.deepEqual(countsOf(again), expected)
    assert.ok(Object.values(again.entities).every(count => count.create === 0))
    assert.equal(again.fingerprint, preview.fingerprint)
    const replay = await h.api('import.apply', owner, { ...files, fingerprint: again.fingerprint })
    assert.equal(replay.job, apply.job)
    assert.equal(replay.state, 'completed')
    assert.equal(h.mails.length, mailsBefore)
    const journal = await h.api('imports', owner)
    assert.equal(journal.length, 1)
    assert.deepEqual(countsOf(journal[0].receipt), expected)
    assert.deepEqual(await h.api('work?limit=100', owner), work)
    assert.deepEqual(await h.api('members', owner), members)
    stages.replay = seconds(replayStart)
    const replacedParts = Buffer.from(files.parts.base64, 'base64').toString('utf8').replace('3.125', '3.250')
    const changed = { ...files, parts: file(filenames.parts, replacedParts, 'text/csv') }
    const changedPreview = await h.api('import.preview', owner, changed)
    assert.ok(changedPreview.conflicts.some(row => row.sourceId === 'part:5001'))
    assert.equal((await h.api('import.apply', owner, { ...changed, fingerprint: changedPreview.fingerprint }, 409)).error, 'maintainx_source_conflicts')
    assert.deepEqual(await h.api('parts', owner), parts)

    // The fictional recipient has ordinary access immediately. Exercise a normal sign-in
    // only after proving that neither import requested one or created an invitation.
    const recipient = await h.signIn(assignee.email)
    const personalOrder = await h.api(`work/${order.id}`, recipient)
    assert.equal(personalOrder.mine, true)
    assert.deepEqual([personalOrder.title, personalOrder.description, personalOrder.status, personalOrder.due_date],
      [orderDetail.title, orderDetail.description, orderDetail.status, orderDetail.due_date])
    await h.api('import.preview', recipient, files, 403)
    await h.api('import.job', owner, { job: apply.job, action: 'undo' }, 409)

    browser = await chromium.launch()
    const ownerPage = await browser.newPage({ ignoreHTTPSErrors: true })
    const recipientPage = await browser.newPage({ ignoreHTTPSErrors: true })
    for (const [page, cookie] of [[ownerPage, owner], [recipientPage, recipient]]) {
      const split = cookie.indexOf('=')
      await page.context().addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: h.origin }])
      assert.equal((await page.goto(`${h.origin}/app/work/${order.id}`)).status(), 200)
      await page.getByText(orderDetail.title, { exact: true }).first().waitFor()
      await page.getByText(assignee.name, { exact: true }).first().waitFor()
    }
    assert.equal((await ownerPage.goto(`${h.origin}/app/assets/${asset.id}`)).status(), 200)
    await ownerPage.getByText(asset.name, { exact: true }).first().waitFor()
    await ownerPage.getByText(/31 min.*Courroie rompue/).first().waitFor()
    await ownerPage.getByText(/Heures moteur: 101[.,]25/).first().waitFor()
    assert.equal((await ownerPage.goto(`${h.origin}/app/parts/${part.id}`)).status(), 200)
    await ownerPage.getByRole('heading', { name: part.name, exact: true }).first().waitFor()
    assert.equal((await ownerPage.goto(`${h.origin}/app/access`)).status(), 200)
    await ownerPage.getByRole('row', { name: /Noémie Martín.*Active/ }).waitFor()
    const signedOut = await browser.newPage({ ignoreHTTPSErrors: true })
    await signedOut.goto(`${h.origin}/app/work/${order.id}`)
    assert.equal(await signedOut.getByText(orderDetail.title, { exact: true }).count(), 0)

    stages.spotChecks = seconds(checkStart)
    console.log('MaintainX rehearsal', JSON.stringify({ counts: expected, seconds: stages, noImportMessages: true, journal: apply.job }))
  } finally {
    await browser?.close()
    await h.close()
  }
}

if (import.meta.main) await maintainxMigrationJourney()
