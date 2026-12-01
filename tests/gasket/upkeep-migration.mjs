import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import * as XLSX from 'xlsx/xlsx.mjs'
import { file, harness } from './harness.mjs'

const assets = [
  ['Asset ID', 'Name', 'Location Name', 'Barcode', 'Serial Number', 'Manufacturer'],
  ['0001700001', 'Chiller 17', 'Cold room', '00017', 'CH-17', 'Chiller supplier'],
]
const work = [
  ['Work Order ID', 'Work Order Title', 'Work Order Status', 'Asset ID', 'Asset Name', 'Location Name', 'Created At', 'Due Date (Date)', 'Completed On (Date)', 'Completed On (Time)', 'Completed By Email', 'Total Parts Cost', 'Total Time Cost', 'Additional Cost', 'Closeout Notes', 'Due Date (Time)'],
  ['0007100001', 'Check the condenser', 'Open', '0001700001', '', 'Cold room', '01/04/27', '01/16/27', '', '', '', '', '', ''],
  ['0007100002', 'Repair the pump', 'In Progress', '', 'Chiller 17', '', '01/04/27', '01/17/27', '', '', '', '', '', ''],
  ['0007100003', 'Changed the belt', 'Complete', '0001700001', '', '', '', '', '01/05/27', '14:36', 'former@example.test', '$12.34', '56.78', '9.00', 'Belt tension verified'],
  ['0007100004', 'Check the backup', 'Open', 'unknown-upkeep-asset', '', '', '01/04/27', '01/17/27', '', '', '', '', '', ''],
]
const pms = [
  ['Schedule ID', 'PM Name', 'Work Order Name', 'Schedule Type', 'Asset ID', 'Checklist ID (separated by comma)', 'Starts on Date', 'This Reoccurs Every (Number)', 'This Reoccurs Every (Days/Weeks/Months/Years)', 'On Day(s) of Week', 'Paused', 'Create First WO Now'],
  ['0008100001', 'Chiller PM', 'Inspect the chiller', 'Calendar', '0001700001', 'legacy-checklist', new Date('2027-01-04T00:00:00Z'), 2, 'Weeks', 'Mo', 'No', 'Yes'],
  ['0008100002', 'Meter PM', 'Inspect after runtime', 'Meter', '0001700001', 'legacy-checklist', '01/04/2027', 2, 'Weeks', 'Mo', 'No', 'Yes'],
]

const csv = rows => rows.map(row => row.map(value => `"${value.replaceAll('"', '""')}"`).join(',')).join('\r\n') + '\r\n'
function workbook(rows) {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows, { dateNF: 'yyyy-mm-dd' }), 'Preventive Maintenance')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

export async function upkeepMigrationJourney() {
  const h = await harness({ clockInstant: Date.parse('2027-01-10T12:00:00Z') })
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Lakeside maintenance', timezone: 'UTC' })
    await h.api('access.give', owner, { name: 'Lee Planner', email: 'planner@example.test', role: 'lead' })
    await h.api('access.give', owner, { name: 'Sam Mechanic', email: 'tech@example.test', role: 'maintainer' })
    const lead = await h.signIn('planner@example.test'), tech = await h.signIn('tech@example.test')
    const preview = (entity, name, data, mappings = {}) => h.api('spreadsheet.preview', lead, {
      provider: 'upkeep', entity, spreadsheet: file(name, data), ...mappings,
    })
    const reviewed = p => ({ ...p.carry, fingerprint: p.fingerprint })
    const apply = p => h.api('spreadsheet.apply', lead, reviewed(p))
    const reconcile = async job => (await h.api(`spreadsheet-imports/${job}/rows`, lead)).rows
    const journal = async () => (await h.api('spreadsheet-imports', lead)).jobs
    const previewHtml = async (entity, filename, data, extra = {}) => {
      const form = new FormData()
      for (const [name, value] of Object.entries({ provider: 'upkeep', entity, ...extra })) form.set(name, value)
      form.set('spreadsheet', new Blob([data]), filename)
      const response = await h.raw('/app/move-in/spreadsheet-preview', { cookie: lead, form })
      assert.equal(response.status, 200)
      return response.text()
    }

    const home = await h.raw('/app/move-in', { cookie: lead })
    const homeHtml = await home.text()
    assert.equal(home.status, 200, homeHtml.match(/<h1>[^<]*<\/h1>/)?.[0])
    assert.match(homeHtml, /Upload UpKeep exports[\s\S]*Preview UpKeep export/)
    assert.equal((await h.raw('/app/move-in', { cookie: tech })).status, 403)

    const sameSourceId = await h.api('spreadsheet.preview', lead, { entity: 'assets', spreadsheet: file('register.csv', csv([
      ['Source ID', 'Tag', 'Name', 'Location'], ['0001700001', 'AIR-42', 'Air dryer', 'Utility room'],
    ])) })
    const spreadsheetJob = await apply(sameSourceId)
    assert.equal(spreadsheetJob.state, 'completed')

    const assetCsv = csv(assets), assetFile = 'upkeep-assets.csv'
    const assetHtml = await previewHtml('assets', assetFile, assetCsv)
    assert.match(assetHtml, /UpKeep preview[\s\S]*1 accepted · 0 rejected[\s\S]*Chiller 17/)
    assert.match(assetHtml, /Fields retained in the journal[\s\S]*Manufacturer/)
    const assetPreview = await preview('assets', assetFile, assetCsv)
    assert.deepEqual(assetPreview.fieldCoverage, [{ field: 'Manufacturer', rows: 1 }])
    await h.api('spreadsheet.preview', lead, { provider: 'upkeep', entity: 'assets', spreadsheet: file('ambiguous.csv', csv([
      ['Asset ID', 'Asset-ID', 'Name'], ['one', 'two', 'Chiller'],
    ])) }, 400)
    await h.api('spreadsheet.preview', lead, { provider: 'upkeep', entity: 'assets', spreadsheet: file('extra-cell.csv', csv([
      ['Asset ID', 'Name'], ['one', 'Chiller', 'overflow'],
    ])) }, 400)
    const asset = assetPreview.accepted[0].targetId
    await h.api(`assets/${asset}`, lead, undefined, 404)
    assert.deepEqual((await journal()).map(job => job.id), [spreadsheetJob.job])
    await h.api('spreadsheet.apply', tech, reviewed(assetPreview), 403)
    const redirect = await h.submit('spreadsheet.apply', lead, reviewed(assetPreview), '/app/move-in')
    assert.equal(redirect.pathname, '/app/move-in')
    assert.equal(redirect.searchParams.has('error'), false)
    const [assetJob] = await journal()
    const [assetRow] = await reconcile(assetJob.id)
    assert.equal(assetJob.provider, 'upkeep')
    assert.equal(assetRow.value.sourceId, '0001700001')
    assert.deepEqual(assetRow.value.source, Object.fromEntries(assets[0].map((header, index) => [header, assets[1][index]])))
    assert.equal((await h.api(`assets/${asset}`, lead)).tag, '00017')
    const [spreadsheetRow] = await reconcile(spreadsheetJob.job)
    assert.equal(spreadsheetRow.value.sourceId, assetRow.value.sourceId)
    assert.notEqual(spreadsheetRow.targetId, assetRow.targetId)
    assert.equal((await h.api(`assets/${spreadsheetRow.targetId}`, lead)).tag, 'AIR-42')
    assert.equal((await apply(assetPreview)).job, assetJob.id)

    const workCsv = csv(work), workFile = 'upkeep-work.csv'
    const workPage = await previewHtml('work', workFile, workCsv)
    assert.match(workPage, /3 accepted · 1 rejected/)
    assert.match(workPage, /Unknown or ambiguous UpKeep asset: unknown-upkeep-asset/)
    const workPreview = await preview('work', workFile, workCsv)
    assert.equal(workPreview.accepted.length, 3)
    assert.equal(workPreview.rejected.length, 1)
    assert.deepEqual(workPreview.fieldCoverage.find(item => item.field === 'Closeout Notes'), { field: 'Closeout Notes', rows: 1 })
    assert.equal((await h.api(`assets/${asset}/history`, lead)).events.some(event => event.kind === 'history'), false)
    await h.api('spreadsheet.apply', lead, { ...reviewed(workPreview), assetMapping: { 'unknown-upkeep-asset': asset } }, 409)
    await h.api('spreadsheet.preview', tech, { provider: 'upkeep', entity: 'work', spreadsheet: file(workFile, workCsv) }, 403)
    const importedWork = await apply(workPreview)
    assert.equal(importedWork.state, 'completed')
    const importedRows = new Map((await reconcile(importedWork.job)).map(row => [row.value.sourceId, row]))
    assert.deepEqual([...importedRows.keys()], ['0007100001', '0007100002', '0007100003'])
    for (const [id, status] of [['0007100001', 'open'], ['0007100002', 'in_progress']]) {
      const row = importedRows.get(id)
      const native = await h.api(`work/${row.targetId}`, lead)
      assert.deepEqual([row.kind, native.status, native.asset_id], ['open', status, asset])
    }
    const done = importedRows.get('0007100003')
    assert.equal(done.kind, 'history')
    assert.equal(done.value.source['Work Order Status'], 'Complete')
    const { sourceSystem, sourceRef, completedOn, completedBy, partsCents, laborCents, otherCents } = done.value.native
    assert.deepEqual([sourceSystem, sourceRef, completedOn, completedBy, partsCents, laborCents, otherCents],
      ['UpKeep', '0007100003', '2027-01-05T14:36', 'former@example.test', 1234, 5678, 900])
    const history = () => h.api(`assets/${asset}/history`, lead)
    assert.ok((await history()).events.some(event => event.kind === 'history' && event.what.includes('Completed in UpKeep (#0007100003')))
    assert.equal((await apply(workPreview)).job, importedWork.job)

    const overlap = await preview('work', 'upkeep-work-next.csv', workCsv, { assetMapping: { 'unknown-upkeep-asset': asset } })
    assert.deepEqual(overlap.accepted.map(row => row.sourceId), ['0007100004'])
    assert.equal(overlap.attention.filter(row => row.reason === 'Already moved in from UpKeep').length, 3)
    assert.deepEqual(overlap.rejected, [])
    const fixed = await apply(overlap)
    assert.equal((await reconcile(fixed.job))[0].value.native.asset_id, asset)
    const changed = [...work[1]]
    changed[2] = 'In Progress'
    const conflicting = await preview('work', 'upkeep-work-changed.csv', csv([work[0], changed]))
    assert.equal(conflicting.accepted.length, 0)
    assert.match(conflicting.rejected[0].reason, /already imported with different values/)
    assert.equal((await history()).events.filter(event => event.kind === 'history').length, 1)

    const heldSource = [...work[1]]
    heldSource[0] = '0007100005'
    heldSource[2] = 'On Hold - Waiting Parts'
    heldSource[14] = '15:45'
    const heldFile = csv([work[0], heldSource])
    const unresolvedHold = await preview('work', 'upkeep-held.csv', heldFile)
    assert.match(unresolvedHold.rejected[0].reason, /Unresolved UpKeep waiting status: Waiting Parts/)
    const waiting = (await h.api('workstatus.save', lead, { label: 'Waiting for supplies', role: ['lead'] })).id
    const held = await preview('work', 'upkeep-held.csv', heldFile, { statusMapping: { 'Waiting Parts': waiting } })
    assert.deepEqual(held.fieldCoverage, [{ field: 'Work Order Status', rows: 1 }, { field: 'Location Name', rows: 1 }, { field: 'Due Date (Time)', rows: 1 }])
    const [heldRow] = await reconcile((await apply(held)).job)
    const heldWork = await h.api(`work/${heldRow.targetId}`, lead)
    assert.deepEqual([heldWork.status, heldWork.waiting_label, heldRow.value.source['Work Order Status']], ['open', 'Waiting for supplies', 'On Hold - Waiting Parts'])

    const checklist = (await h.api('checklist.create', lead, { name: 'Chiller inspection', items: ['Check the condenser'] })).id
    const pmData = workbook(pms), pmFile = 'upkeep-pm.xlsx'
    const unresolved = await preview('pms', pmFile, pmData)
    assert.equal(unresolved.accepted.length, 0)
    assert.ok(unresolved.rejected.some(row => row.reason.includes('Unresolved UpKeep checklist: legacy-checklist')))
    const pmMappings = { checklistMapping: { 'legacy-checklist': checklist } }
    const pmPage = await previewHtml('pms', pmFile, pmData, { checklistMapping: JSON.stringify(pmMappings.checklistMapping) })
    assert.match(pmPage, /1 accepted · 1 rejected/)
    assert.match(pmPage, /Calendar PM · paused/)
    const pmPreview = await preview('pms', pmFile, pmData, pmMappings)
    assert.equal(pmPreview.accepted.length, 1)
    assert.match(pmPreview.rejected[0].reason, /Only UpKeep calendar PMs/)
    assert.deepEqual(await h.api('schedules', lead), [])
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] })
    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true })
      await context.addCookies(lead.split('; ').map(pair => {
        const split = pair.indexOf('=')
        return { name: pair.slice(0, split), value: pair.slice(split + 1), url: h.origin }
      }))
      const page = await context.newPage()
      await page.goto(`${h.origin}/app/move-in`)
      const upload = page.locator('#upkeep')
      await upload.locator('select[name="entity"]').selectOption('pms')
      await upload.locator('input[type="file"]').setInputFiles({ name: pmFile, mimeType: 'application/octet-stream', buffer: pmData })
      await upload.getByRole('button', { name: 'Preview UpKeep export' }).click()
      await page.getByRole('heading', { name: 'UpKeep preview' }).waitFor()
      await page.getByText('Map assets, assignees, teams and checklists', { exact: true }).click()
      await page.getByLabel('Checklist: legacy-checklist').selectOption(checklist)
      await page.getByRole('button', { name: 'Review mappings' }).click()
      await page.getByRole('cell', { name: 'Calendar PM · paused' }).waitFor()
      await page.getByRole('button', { name: 'Apply accepted rows' }).click()
      await page.waitForURL(url => url.pathname === '/app/move-in')
      await page.getByText(`UpKeep · ${pmFile} · pms`, { exact: true }).waitFor()
    } finally { await browser.close() }
    const importedPm = (await journal()).find(job => job.provider === 'upkeep' && job.entity === 'pms')
    assert.equal(importedPm.state, 'completed')
    const [pmRow] = await reconcile(importedPm.id)
    assert.equal(pmRow.value.sourceId, '0008100001')
    assert.equal(pmRow.value.source.Paused, 'No')
    assert.equal(pmRow.value.source['Create First WO Now'], 'Yes')
    const schedules = async () => await h.api('schedules', lead)
    const [schedule] = await schedules()
    assert.deepEqual([schedule.id, schedule.title, schedule.asset_id, schedule.every_days, schedule.next_due_date, schedule.active],
      [pmRow.targetId, 'Inspect the chiller', asset, 14, '2027-01-04', 0])
    assert.deepEqual((await h.api('workorders.generate', lead, {})).created, [])
    assert.equal((await apply(pmPreview)).job, importedPm.id)
    assert.equal((await schedules()).length, 1)
    assert.equal((await h.api('spreadsheet.job', lead, { job: importedPm.id, action: 'undo' })).state, 'undone')
    assert.equal((await schedules()).length, 0)

    const locationPm = workbook([
      ['Schedule ID', 'Work Order Name', 'Schedule Type', 'Location ID', 'Starts on Date', 'This Reoccurs Every (Number)', 'This Reoccurs Every (Days/Weeks/Months/Years)'],
      ['0008100003', 'Inspect the loading dock', 'Calendar', 'LOC-17', '01/11/2027', 4, 'Days'],
      ['0008100004', 'Monthly review', 'Calendar', 'LOC-17', '01/11/2027', 1, 'Months'],
    ])
    const unlinkedLocation = await preview('pms', 'location-pm.xlsx', locationPm, { defaultChecklist: checklist })
    assert.ok(unlinkedLocation.rejected.every(row => row.reason === 'Unresolved UpKeep location: LOC-17'))
    const located = await preview('pms', 'location-pm.xlsx', locationPm, { defaultChecklist: checklist, locationMapping: { 'LOC-17': 'Loading dock' } })
    assert.equal(located.accepted.length, 1)
    assert.match(located.rejected[0].reason, /day or week interval/)
    assert.equal((await apply(located)).state, 'completed')
    const [importedLocation] = await schedules()
    assert.deepEqual([importedLocation.location, importedLocation.asset_id, importedLocation.active], ['Loading dock', null, 0])
  } finally {
    await h.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await upkeepMigrationJourney()
  console.log('UpKeep migration journey passed')
}
