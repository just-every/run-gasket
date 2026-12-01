import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { file, harness } from './harness.mjs'

async function browserImport(company, owner, filename, csv) {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ['--no-sandbox'] })
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true })
    await context.addCookies(owner.split('; ').map(pair => {
      const at = pair.indexOf('=')
      return { name: pair.slice(0, at), value: pair.slice(at + 1), url: company.origin }
    }))
    const page = await context.newPage()
    await page.goto(`${company.origin}/app/more`)
    await page.getByRole('link', { name: 'Move in from Fiix' }).click()
    await page.getByLabel('Fiix asset export (CSV)').setInputFiles({ name: filename, mimeType: 'text/csv', buffer: Buffer.from(csv) })
    await page.getByLabel('Default location').fill('Unassigned bay')
    await page.getByRole('button', { name: 'Preview Fiix assets' }).click()
    await page.getByText('11 to create · 0 already imported · 5 rejected.', { exact: false }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await Promise.all([
      page.waitForURL(url => url.pathname === '/app/move-in/fiix' && url.searchParams.has('notice')),
      page.getByRole('button', { name: 'Apply accepted rows' }).click(),
    ])
    await page.getByRole('link', { name: filename }).click()
    await page.getByRole('heading', { name: 'Fiix import review' }).waitFor()
    await page.getByRole('link', { name: 'Download original CSV' }).waitFor()
  } finally {
    await browser.close()
  }
}

async function hierarchyJourney(company, owner) {
  const rows = [
    'Code,Name,Location,Location Code,Parent Code,Level',
    'F-C,Drive,,F-M,,',
    'F-M,Pump assembly,,,F-P,machine',
    'F-P,Pump house,West yard,,,building',
    'F-BAD,Wrong level,,,F-C,line',
    'F-ORPHAN,Missing parent,,,F-MISSING,',
    'F-CYCLE1,Cycle 1,,,F-CYCLE2,',
    'F-CYCLE2,Cycle 2,,,F-CYCLE1,',
  ]
  const input = { assets: file('hierarchy.csv', rows.join('\n')) }
  const preview = await company.api('fiix.preview', owner, input)
  assert.deepEqual(preview.accepted.map(row => [row.tag, row.parentTag, row.location]), [
    ['F-C', 'F-M', 'West yard'], ['F-M', 'F-P', 'West yard'], ['F-P', undefined, 'West yard'],
  ])
  assert.equal(preview.rejected.length, 4)
  assert.ok(preview.rejected.some(row => row.reason.includes('cannot hold a line')))
  assert.ok(preview.rejected.some(row => row.reason.includes('F-MISSING')))
  assert.equal(preview.rejected.filter(row => row.reason.includes('cycle')).length, 2)
  const { job, state } = await company.api('fiix.apply', owner, { ...preview.carry, fingerprint: preview.fingerprint })
  assert.equal(state, 'completed')
  const assets = new Map((await company.api('assets', owner)).map(row => [row.tag, row]))
  assert.equal(assets.get('F-C').parent_id, assets.get('F-M').id)
  assert.equal(assets.get('F-C').level, 'component')
  assert.equal(assets.get('F-M').parent_id, assets.get('F-P').id)
  assert.equal(assets.get('F-P').level, 'building')
  assert.equal((await company.api('fiix.preview', owner, input)).fingerprint, preview.fingerprint)
  const child = await company.api('asset.create', owner, { tag: 'F-LATER', name: 'Later child', location: 'West yard', level: 'component', parent: assets.get('F-C').id })
  const blocked = await company.api('fiix.job', owner, { job, action: 'undo' }, 409)
  assert.equal(blocked.error, 'undo_blocked')
  assert.deepEqual(blocked.detail.blockers.map(row => row.tag), ['F-C'])
  const review = await company.raw(`/app/move-in/fiix/${job}`, { cookie: owner })
  assert.match(await review.text(), /Records blocking undo[\s\S]*F-C/)
  assert.equal((await company.api('assets', owner)).length, assets.size + 1)
  await company.api('asset.move', owner, { asset: child.id, revision: 1, parent: '' })
  assert.equal((await company.api('fiix.job', owner, { job, action: 'undo' })).state, 'undone')
  assert.equal((await company.api('fiix.job', owner, { job, action: 'undo' })).state, 'undone')
  const remaining = await company.api('assets', owner)
  assert.ok(remaining.some(row => row.id === child.id))
  assert.ok(remaining.every(row => !['F-C', 'F-M', 'F-P'].includes(row.tag)))
}

async function checkpointJourney(company, owner) {
  const rows = 125
  const csv = ['Code,Name,Location', ...Array.from({ length: rows }, (_, i) => `BATCH-${i},Equipment ${i},Workshop`)].join('\n')
  const preview = await company.api('fiix.preview', owner, { assets: file('batch.csv', csv) })
  const input = { ...preview.carry, fingerprint: preview.fingerprint }
  const [first, concurrent] = await Promise.all([
    company.api('fiix.apply', owner, input), company.api('fiix.apply', owner, input),
  ])
  assert.equal(first.job, concurrent.job)
  const prior = (await company.api('fiix-imports', owner)).jobs.find(job => job.id === first.job)
  assert.ok(prior.checkpoint > 0 && prior.checkpoint < prior.total, 'the journal exposes a durable partial checkpoint')
  let rollback = await company.api('fiix.job', owner, { job: first.job, action: 'rollback' })
  for (let attempt = 0; attempt < 4 && rollback.state === 'rolling_back'; attempt++) {
    rollback = await company.api('fiix.job', owner, { job: first.job, action: 'rollback' })
  }
  assert.equal(rollback.state, 'rolled_back')
  assert.equal((await company.api('assets', owner)).filter(row => row.tag.startsWith('BATCH-')).length, 0)
  const second = await company.api('fiix.apply', owner, input)
  assert.notEqual(second.job, first.job)
  await company.stop()
  const restarted = await harness({ installation: company.installation, vars: company.vars })
  try {
    let resume = await restarted.api('fiix.job', owner, { job: second.job, action: 'resume' })
    for (let attempt = 0; attempt < 4 && resume.state === 'applying'; attempt++) {
      resume = await restarted.api('fiix.job', owner, { job: second.job, action: 'resume' })
    }
    assert.equal(resume.state, 'completed')
    assert.equal((await restarted.api('assets', owner)).filter(row => row.tag.startsWith('BATCH-')).length, rows)
    assert.equal((await restarted.api('fiix.apply', owner, input)).job, second.job)
    const audit = await restarted.api('audit?action=import.apply', owner)
    assert.equal(audit.rows.filter(row => row.subject === second.job).length, 1)
  } finally {
    await restarted.close()
  }
}

export async function fiixImportJourney() {
  const csv = await readFile(new URL('./fixtures/fiix-assets.csv', import.meta.url), 'utf8')
  const filename = 'Assets-10.csv'
  const input = { assets: file(filename, csv, 'text/csv'), defaultLocation: 'Unassigned bay' }
  const [company, other] = await Promise.all([harness(), harness()])
  try {
    const [owner, otherOwner] = await Promise.all([company.owner(), other.owner()])
    await company.api('site.configure', owner, { name: 'Brasserie du Canal', timezone: 'America/Toronto' })
    await other.api('site.configure', otherOwner, { name: 'North Works', timezone: 'UTC' })
    await company.api('asset.create', owner, { tag: 'exist-01', name: 'Native filler', location: 'Cellar' })
    await company.api('access.give', owner, { name: 'Sam Mechanic', email: 'sam@example.test', role: 'maintainer' })
    const tech = await company.signIn('sam@example.test')
    const leadMember = await company.api('access.give', owner, { name: 'Lee Lead', email: 'lead@example.test', role: 'lead' })
    const lead = await company.signIn('lead@example.test')
    await company.api('fiix.preview', tech, input, 403)
    await company.api('fiix-imports', tech, undefined, 403)
    await company.api('fiix.preview', undefined, input, 401)
    const plannedSite = await company.api('site.create', owner, { name: 'Future site', timezone: 'UTC' })
    const scoped = await company.raw('/api/gasket/fiix.preview', { cookie: owner, body: input, headers: { 'X-Gasket-Site': plannedSite.id } })
    assert.equal(scoped.status, 409)
    assert.equal((await scoped.json()).error, 'site_not_operational')

    const more = await company.raw('/app/more', { cookie: owner })
    assert.equal(more.status, 200)
    assert.match(await more.text(), /href="\/app\/move-in\/fiix">Move in from Fiix/)
    const moveIn = await company.raw('/app/move-in', { cookie: owner })
    assert.equal(moveIn.status, 200)
    assert.match(await moveIn.text(), /href="\/app\/move-in\/fiix">Move in from Fiix/)
    const uploadPage = await company.raw('/app/move-in/fiix', { cookie: owner })
    assert.equal(uploadPage.status, 200)
    assert.match(await uploadPage.text(), /Preview Fiix assets/)
    assert.equal((await company.raw('/app/move-in/fiix', { cookie: tech })).status, 403)

    const minimalInput = { assets: file('Assets-11.csv', '\ufeffLocation,Asset Status,Name,Code,Site,Vendors,Customers\r\n\r\nRoof,on,Fan,FAN-01,"2,691,026",,\r\n') }
    const minimal = await company.api('fiix.preview', owner, minimalInput)
    assert.deepEqual(minimal.accepted[0], { row: 3, tag: 'FAN-01', name: 'Fan', location: 'Roof', unchanged: false })
    const missingLocation = await company.api('fiix.preview', owner, { assets: input.assets })
    assert.ok(missingLocation.rejected.some(row => /row 3$/.test(row.location) && /Location is missing/.test(row.reason)))
    await company.api('fiix.preview', owner, { assets: file('wrong.csv', 'ID,Title\nCW-001,Work order\n') }, 400)

    const preview = await company.api('fiix.preview', lead, input)
    assert.equal(preview.accepted.length, 11)
    assert.equal(preview.rejected.length, 5)
    assert.equal(preview.sourceSha256, createHash('sha256').update(csv).digest('hex'))
    for (const [field, rows] of [['Site', 11], ['Vendors', 2], ['Location', 2], ['Asset Status', 11]]) {
      assert.ok(preview.attention.some(item => item.field === field && item.rows === rows), field)
    }
    for (const reason of ['Duplicate Fiix code from row 3', 'Code is required', 'Name is required', 'already used in Gasket', 'Column count differs']) {
      assert.ok(preview.rejected.some(row => row.reason.includes(reason)), reason)
    }
    assert.equal((await company.api('assets', owner)).length, 1, 'preview leaves native assets alone')
    assert.deepEqual((await company.api('fiix-imports', owner)).jobs, [])
    await company.api('fiix.apply', owner, { ...preview.carry, defaultLocation: 'Different bay', fingerprint: preview.fingerprint }, 409)
    await company.api('fiix.apply', tech, { ...preview.carry, fingerprint: preview.fingerprint }, 403)

    const form = new FormData()
    form.set('assets', new File([csv], filename, { type: 'text/csv' }))
    form.set('defaultLocation', input.defaultLocation)
    const reviewReceipt = 'fac7ed02-9f11-47f9-aa25-09fb33c77b36'
    form.set('__gk_save', reviewReceipt)
    const browserPreview = await company.raw('/app/move-in/fiix/preview', { cookie: owner, form })
    assert.equal(browserPreview.status, 200)
    const html = await browserPreview.text()
    assert.match(html, /11 to create · 0 already imported · 5 rejected/)
    assert.match(html, /Fields to review/)
    assert.match(html, /Vendors/)
    assert.match(html, /Convoyeur &quot;Nord&quot;, ligne A/)
    assert.match(html, /action="\/app\/do\/fiix.apply"/)
    assert.equal((await company.raw(`/app/save-receipts/${reviewReceipt}`, { cookie: owner })).status, 404)
    await browserImport(company, owner, filename, csv)

    const { jobs } = await company.api('fiix-imports', owner)
    assert.equal(jobs.length, 1)
    const job = jobs[0].id
    const downloadPath = `/app/move-in/fiix/${job}/source.csv`
    assert.equal(jobs[0].state, 'completed')
    const source = await company.raw(downloadPath, { cookie: lead })
    assert.equal(source.status, 200)
    assert.equal(await source.text(), csv)
    assert.equal((await company.raw(downloadPath, { cookie: tech })).status, 403)
    assert.equal((await company.raw(downloadPath)).status, 303)
    const audit = await company.raw('/app/audit?action=import.apply', { cookie: owner })
    assert.match(await audit.text(), /Moved in from Fiix/)
    const assets = await company.api('assets', owner)
    assert.equal(assets.length, 12)
    const conveyor = await company.api(`assets/${assets.find(row => row.tag === '00017').id}`, owner)
    assert.deepEqual([conveyor.name, conveyor.location, conveyor.serial, conveyor.category, conveyor.origin], ['Convoyeur "Nord", ligne A', 'Emballage, quai 2', '000009', 'Conveyors', 'import'])
    assert.match(conveyor.notes, /Courroie alimentaire, largeur 600 mm\nMake: Mécano\nModel: CV-600/)
    assert.match(conveyor.notes, /Fiix date received: Jan 15, 2026/)
    assert.match(conveyor.notes, /Fiix date of expiry: Jan 1, 2030/)
    assert.equal(assets.find(row => row.tag === 'CF-002').location, 'Unassigned bay')
    assert.equal(assets.find(row => row.tag === 'exist-01').name, 'Native filler')

    const replay = await company.api('fiix.preview', owner, input)
    assert.ok(replay.accepted.every(row => row.unchanged))
    assert.equal(replay.fingerprint, preview.fingerprint)
    assert.deepEqual(await company.api('fiix.apply', owner, { ...replay.carry, fingerprint: replay.fingerprint }), { job, state: 'completed' })
    assert.equal((await company.api('fiix-imports', owner)).jobs.length, 1)
    assert.equal((await company.api('assets', owner)).length, assets.length)

    const changed = await company.api('fiix.preview', owner, { assets: file(filename, csv.replace('Blast freezer', 'Changed name')), defaultLocation: input.defaultLocation })
    assert.ok(changed.rejected.some(row => /already imported with different values/.test(row.reason)))
    const corrected = await company.api('fiix.preview', owner, { assets: file('corrected.csv', 'Location,Asset Status,Name,Code,Site,Vendors,Customers\nMaintenance shop,on,Bench drill,FIX-013,2691026,,\n') })
    assert.equal(corrected.accepted.length, 1, 'a rejected row does not claim the corrected code')
    assert.equal((await company.api('fiix.apply', owner, { ...corrected.carry, fingerprint: corrected.fingerprint })).state, 'completed')

    const otherPreview = await other.api('fiix.preview', otherOwner, minimalInput)
    assert.notEqual(otherPreview.fingerprint, minimal.fingerprint, 'the same plan has an installation-specific review')
    await other.api('fiix.apply', otherOwner, { ...minimal.carry, fingerprint: minimal.fingerprint }, 409)
    await other.api('fiix.job', otherOwner, { job, action: 'undo' }, 404)
    assert.equal((await other.raw(downloadPath, { cookie: otherOwner })).status, 404)
    await other.api(`assets/${conveyor.id}`, otherOwner, undefined, 404)
    assert.equal((await other.raw('/api/gasket/fiix-imports', { cookie: owner })).status, 401)
    assert.deepEqual((await other.api('fiix-imports', otherOwner)).jobs, [])
    assert.deepEqual(await other.api('assets', otherOwner), [])

    assert.equal((await company.api('fiix.job', owner, { job, action: 'undo' })).state, 'undone')
    assert.deepEqual((await company.api('assets', owner)).map(row => row.tag), ['FIX-013', 'exist-01'])
    await company.api('access.end', owner, { member: leadMember.id })
    await company.api('fiix.apply', lead, { ...preview.carry, fingerprint: preview.fingerprint }, 401)
    assert.equal((await company.raw(downloadPath, { cookie: lead })).status, 303)
    await hierarchyJourney(company, owner)
    await checkpointJourney(company, owner)
  } finally {
    await Promise.all([company.close(), other.close()])
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await fiixImportJourney()
  console.log('Fiix asset CSV move-in passed')
}
