import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { file, harness } from './harness.mjs'
import { png } from './fixtures.mjs'
import { installation } from './installation.mjs'

const email = 'mira@atlas-robotics.example'
const label = 'ATLAS-042 · Report a robot fault'
const portalName = 'Atlas Robotics Fleet Support'
const branding = JSON.parse(await readFile(new URL('../../src/branding.json', import.meta.url)))

async function checkBrand(h, owner, { portal, target }) {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 320, height: 700 } })
    await context.addCookies(owner.split('; ').map(pair => {
      const at = pair.indexOf('=')
      return { name: pair.slice(0, at), value: pair.slice(at + 1), url: h.origin }
    }))
    const page = await context.newPage()
    await page.goto(h.origin + '/app')
    assert.equal(await page.locator('.gk-brand').innerText(), branding.name)
    assert.ok(await page.locator('.gk-menu-button').isVisible(), 'mobile menu is visible')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the work page fits the phone')
    assert.ok(await page.locator('.gk-menu-button').evaluate(menu => menu.getBoundingClientRect().right <= innerWidth), 'the wordmark leaves space for the menu')
    await context.clearCookies()
    await page.goto(h.origin + `/request/${portal}?target=${target}`)
    assert.equal(await page.locator('img[src="/brand/mark.svg"]').getAttribute('alt'), branding.name)
    const rgb = [1, 3, 5].map(start => parseInt(branding.primaryColor.slice(start, start + 2), 16)).join(', ')
    assert.equal(await page.locator('#request-form button[type="submit"]').evaluate(button => getComputedStyle(button).backgroundColor), `rgb(${rgb})`)
  } finally { await browser.close() }
}

async function readAtlas(h, owner, { asset, field, portal, target }) {
  const filter = new URLSearchParams({ field, value: 'Pilot' })
  assert.deepEqual((await h.api(`assets?${filter}`, owner)).map(row => row.id), [asset])
  assert.deepEqual((await h.api(`search?kind=asset&${filter}`, owner)).rows.map(row => row.id), [asset])
  assert.equal((await h.api(`assets/${asset}`, owner)).customFields.find(row => row.id === field).value, 'Pilot')
  const csv = await (await h.raw(`/app/assets.csv?${filter}`, { cookie: owner })).text()
  assert.match(csv, /Fleet channel/)
  assert.match(csv, /ATLAS-042.*Pilot/)
  const intake = await h.raw(`/request/${portal}?target=${target}`)
  assert.equal(intake.status, 200)
  const page = await intake.text()
  assert.ok(page.includes(portalName), 'public portal shows the Atlas support name')
  assert.ok(page.includes('Report a robot fault'), 'public portal shows the published robot label')
  const notices = await (await h.raw('/app/notices', { cookie: owner })).text()
  assert.match(notices, /escalate to leads after 1 day overdue.*supervisors after 3 days/)
}

async function checkRole(h, maintainer, assigned, { privateWork, evidence, photo, signature }) {
  assert.equal((await h.api('me', maintainer)).role, 'maintainer')
  assert.ok((await h.api(`work/${assigned}`, maintainer)).id)
  const restricted = [
    `/api/gasket/work/${privateWork}`, `/api/gasket/work/${privateWork}/comments`,
    `/api/gasket/work/${privateWork}/safety`, `/app/work/${privateWork}`,
    `/app/evidence/${evidence}`, `/app/comment-photos/${photo}`, `/app/signatures/${signature}`,
  ]
  for (const path of restricted) assert.equal((await h.raw(path, { cookie: maintainer })).status, 403, path)
  assert.equal((await h.raw('/app/access', { cookie: maintainer })).status, 403)
  assert.equal((await h.raw('/app/assets.csv', { cookie: maintainer })).status, 403)
  await h.api('workorder.review', maintainer, { workOrder: assigned, decision: 'approve', version: 1 }, 403)
}

export async function atlasAdoptionJourney() {
  const source = await harness()
  let fresh
  try {
    const owner = await source.owner()
    const configure = { name: 'Berlin Integration Workshop', timezone: 'Europe/Berlin', leadDays: 7 }
    const firstSite = await source.raw('/app/site', { cookie: owner })
    assert.match(await firstSite.text(), /<option value="Europe\/Berlin">Europe\/Berlin<\/option>/)
    assert.equal((await source.submit('site.configure', owner, configure, '/app/site')).searchParams.get('error'), null)
    const { id: field } = await source.api('customfield.save', owner, {
      name: 'Fleet channel', entityType: 'asset', scope: 'organization', type: 'single', options: 'Pilot,Production', required: true,
    })
    const robot = { tag: 'ATLAS-042', name: 'Dockrunner 42', location: 'Integration Bay 2' }
    await source.api('asset.create', owner, robot, 400)
    const { id: asset } = await source.api('asset.create', owner, { ...robot, customValues: { [field]: 'Pilot' } })
    const { id: portal } = await source.api('request.portal', owner, { name: portalName, mode: 'public', publicConsent: true })
    const { id: target } = await source.api('request.target', owner, { portal, kind: 'asset', asset, name: label, publishConsent: true })
    await source.api('chase.rule', owner, { remindBeforeDays: 1, responseWithinDays: 1, leadAfterDays: 1, supervisorAfterDays: 3 })
    const { id: member } = await source.api('access.give', owner, { name: 'Mira Vogt', email, role: 'maintainer' })
    const maintainer = await source.signIn(email)
    const ownerIdentity = await source.api('me', owner)
    const order = { asset, due: ownerIdentity.today }
    const { id: assigned } = await source.api('workorder.create', owner, { ...order, title: 'Inspect ATLAS-042 docking sensor', assignee: member })
    const { id: privateWork } = await source.api('workorder.create', owner, { ...order, title: 'Review pilot spare inventory', assignee: ownerIdentity.id })
    const original = file('dock-test.png', png, 'image/png')
    const { evidence } = await source.api('workorder.evidence', owner, { workOrder: privateWork, file: original })
    await source.api('comment.post', owner, { workOrder: privateWork, body: 'Docking witness mark', photo: [original] })
    const photo = (await source.api(`work/${privateWork}/comments`, owner)).comments[0].photos[0].id
    const { version: privateVersion } = await source.api(`work/${privateWork}`, owner)
    const { signature } = await source.api('workorder.sign', owner, { workOrder: privateWork, role: 'customer', name: 'Pilot witness', version: privateVersion, mark: original })
    const privateRefs = { privateWork, evidence, photo, signature }
    const refs = { asset, field, portal, target }
    await readAtlas(source, owner, refs)
    await checkBrand(source, owner, refs)
    await checkRole(source, maintainer, assigned, privateRefs)
    await source.api('workorder.collaborate', owner, { workOrder: privateWork, member })
    assert.equal((await source.api(`work/${privateWork}`, maintainer)).id, privateWork)
    await source.api('workorder.collaborate', owner, { workOrder: privateWork, member, remove: true })
    await source.api(`work/${privateWork}`, maintainer, undefined, 403)
    const raised = (await source.api('workorder.create', maintainer, { ...order, title: 'Docking alignment check for lead', unassigned: true })).id
    assert.equal((await source.api(`work/${raised}`, maintainer)).id, raised)
    await source.api('workorder.assign', owner, { workOrder: raised, assignee: member })
    await source.api('workorder.assign', owner, { workOrder: raised, assignee: ownerIdentity.id })
    await source.api('comment.post', maintainer, { workOrder: raised, body: 'Alignment checked before handoff.' })
    assert.equal((await source.api(`work/${raised}`, maintainer)).id, raised)
    const { version } = await source.api(`work/${assigned}`, maintainer)
    await source.api('workorder.submit', maintainer, { workOrder: assigned, version })

    await source.stop()
    const archive = join(source.installation.root, 'exports', 'atlas-robotics.rer')
    await source.installation.rer('export', '--output', archive)
    fresh = await installation()
    await fresh.rer('import', '--input', archive, '--yes')
    const restored = await harness({ installation: fresh, vars: source.vars })
    try {
      assert.equal((await restored.raw('/api/gasket/me', { cookie: maintainer })).status, 401)
      const newOwner = await restored.signIn(source.vars.OWNER_EMAIL)
      assert.equal((await restored.raw('/setup', { cookie: newOwner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
      assert.equal((await restored.api('me', newOwner)).id, ownerIdentity.id)
      const freshMaintainer = await restored.signIn(email)
      await readAtlas(restored, newOwner, refs)
      await checkRole(restored, freshMaintainer, assigned, privateRefs)
      assert.equal((await restored.api('me', freshMaintainer)).id, member)
      assert.equal((await restored.api(`work/${assigned}`, freshMaintainer)).status, 'submitted')
      const site = await (await restored.raw('/app/site', { cookie: newOwner })).text()
      assert.match(site, /Berlin Integration Workshop/)
      assert.match(site, /Europe\/Berlin/)
      const recoveredEvidence = await restored.raw(`/app/evidence/${evidence}`, { cookie: newOwner })
      assert.equal(recoveredEvidence.status, 200)
      assert.deepEqual(Buffer.from(await recoveredEvidence.arrayBuffer()), Buffer.from(png))
      const recoveredPhoto = await restored.raw(`/app/comment-photos/${photo}`, { cookie: newOwner })
      const recoveredSignature = await restored.raw(`/app/signatures/${signature}`, { cookie: newOwner })
      for (const response of [recoveredPhoto, recoveredSignature]) {
        assert.equal(response.status, 200)
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(png))
      }
      const receipt = (await restored.api('recovery', newOwner)).restore
      assert.equal(receipt.kind, 'restore')
      await restored.api('recovery.drill', newOwner, { receipt: receipt.id, confirm: true })
      assert.ok((await restored.api('recovery', newOwner)).drill)
    } finally {
      await restored.close()
    }
    console.log('Atlas register, portal, chase rule, maintainer boundaries and fresh archive restore passed')
  } finally {
    await source.close()
    await fresh?.remove()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await atlasAdoptionJourney()
