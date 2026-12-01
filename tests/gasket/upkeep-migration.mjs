import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import * as XLSX from 'xlsx/xlsx.mjs'
import { file, harness } from './harness.mjs'

const csv = rows => rows.map(row => row.map(value => `"${value.replaceAll('"', '""')}"`).join(',')).join('\r\n') + '\r\n'
const assets = csv([
  ['Asset ID', 'Name', 'Description', 'Barcode', 'Location Name', 'Serial Number', 'Category'],
  ['00017', 'Chiller 17', 'North refrigeration loop', '00035', 'Cold room', '001122', 'HVAC'],
])
const workHeader = [
  'Work Order ID', 'Work Order Title', 'Work Order Status', 'Asset ID', 'Asset Name', 'Location Name',
  'Created At', 'Due Date (Date)', 'Completed On (Date)', 'Completed On (Time)', 'Completed By Email',
  'Assigned To Email', 'Priority', 'Total Parts Cost', 'Total Time Cost', 'Additional Cost',
]
const workRows = [
  ['00017', 'Check chiller vibration', 'Open', '00017', 'Chiller 17', 'Cold room', '04/18/26', '04/24/26', '', '', '', '', 'Medium', '2.50', '', ''],
  ['00018', 'Replace chiller fan', 'Complete', '', 'Chiller 17', 'Cold room', '', '', '04/20/26', '13:15', 'retired@example.test', 'former@example.test', '', '$1,234.56', '78.90', '12'],
  ['00019', 'Check fan alignment', 'In Progress', 'unknown-asset', 'Chiller 17', 'Cold room', '2026-04-19T12:30', '2026-04-24', '', '', '', '', 'High', '', '', ''],
]
const pm = csv([
  ['Template ID', 'Schedule ID', 'PM Name', 'Work Order Name', 'Schedule Type', 'Starts on Date',
    'This Reoccurs Every (Number)', 'This Reoccurs Every (Days/Weeks/Months/Years)', 'On Day(s) of Week',
    'Is Next Occurrence Based on Completion', 'Asset ID', 'Checklist ID (separated by comma)', 'Paused', 'Create First WO Now'],
  ['template-1', '00027', 'Chiller upkeep', 'Inspect condenser', 'Calendar', '04/20/2026', '2', 'Weeks', 'Mo', 'No', '00017', 'legacy-checklist', 'No', 'Yes'],
  ['template-1', '00028', 'Chiller upkeep', 'Inspect runtime', 'Meter', '', '', '', '', '', '00017', '', 'No', 'Yes'],
])
function workbook(rows) {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Work Orders')
  return XLSX.write(book, {type:'buffer', bookType:'xlsx'})
}

export async function upkeepMigrationJourney() {
  const h = await harness({clockInstant: Date.parse('2026-04-22T18:00:00Z')})
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, {name:'Cold room maintenance', timezone:'America/New_York'})
    await h.api('access.give', owner, {name:'Lee Planner', email:'planner@example.test', role:'lead'})
    await h.api('access.give', owner, {name:'Sam Mechanic', email:'tech@example.test', role:'maintainer'})
    const lead = await h.signIn('planner@example.test'), tech = await h.signIn('tech@example.test')
    const checklist = (await h.api('checklist.create', owner, {name:'Condenser inspection', items:['Inspect the condenser fins']})).id
    const preview = (entity, spreadsheet, maps = {}) => h.api('spreadsheet.preview', lead, {provider:'upkeep', entity, spreadsheet, ...maps})
    const apply = async p => {
      const result = await h.api('spreadsheet.apply', lead, {...p.carry, fingerprint:p.fingerprint})
      assert.equal(result.state, 'completed')
      return result.job
    }
    const rowsFor = async job => (await h.api(`spreadsheet-imports/${job}/rows`, lead)).rows
    const journal = async () => (await h.api('spreadsheet-imports', lead)).jobs

    const assetFile = file('upkeep-assets.csv', assets)
    const assetPreview = await preview('assets', assetFile)
    assert.deepEqual(assetPreview.rejected, [])
    assert.equal((await h.api('assets', lead)).length, 0)
    assert.equal((await journal()).length, 0)
    const assetJob = await apply(assetPreview)
    const [assetRow] = await rowsFor(assetJob)
    const asset = assetRow.targetId
    assert.equal(assetRow.value.sourceId, '00017')
    assert.equal(assetRow.value.source['Asset ID'], '00017')
    const register = await h.api(`assets/${asset}`, lead)
    assert.deepEqual([register.tag, register.name, register.location, register.serial], ['00035', 'Chiller 17', 'Cold room', '001122'])

    const spreadsheet = file('upkeep-work-orders.xlsx', workbook([workHeader, ...workRows]))
    const original = await preview('work', spreadsheet)
    assert.deepEqual(original.accepted.map(row => [row.sourceId, row.kind]), [['00017', 'open'], ['00018', 'history']])
    assert.match(original.rejected[0].reason, /Unresolved UpKeep asset ID: unknown-asset/)
    const upload = new FormData()
    upload.set('provider', 'upkeep')
    upload.set('entity', 'work')
    upload.set('spreadsheet', new File([Buffer.from(spreadsheet.base64, 'base64')], spreadsheet.filename))
    const page = await h.raw('/app/move-in/spreadsheet-preview', {cookie:lead, form:upload})
    assert.equal(page.status, 200)
    assert.match(await page.text(), /Unresolved UpKeep asset ID: unknown-asset/)
    assert.equal((await h.api('work', lead)).length, 0)
    for (const cookie of [tech, undefined]) {
      const response = await h.raw('/api/gasket/spreadsheet.apply', {cookie, body:{...original.carry, fingerprint:original.fingerprint}})
      assert.equal(response.status, cookie ? 403 : 401)
    }
    assert.equal((await h.api('spreadsheet.apply', lead, {...original.carry, fingerprint:'modified'}, 409)).error, 'reviewed_fingerprint_changed')
    const workJob = await apply(original)
    const [open, history] = await rowsFor(workJob)
    assert.deepEqual([open.value.sourceId, open.value.source['Work Order Status'], open.value.source['Total Parts Cost']], ['00017', 'Open', '2.50'])
    const nativeWork = await h.api(`work/${open.targetId}`, lead)
    assert.deepEqual([nativeWork.status, nativeWork.asset_id, nativeWork.due_date, nativeWork.created_via], ['open', asset, '2026-04-24', 'upkeep'])
    assert.deepEqual([history.value.sourceId, history.value.source['Work Order Status'], history.value.native.sourceSystem,
      history.value.native.completedOn, history.value.native.completedBy, history.value.native.partsCents, history.value.native.laborCents,
      history.value.native.otherCents], ['00018', 'Complete', 'UpKeep', '2026-04-20T13:15', 'retired@example.test', 123456, 7890, 1200])
    const events = (await h.api(`assets/${asset}/history`, lead)).events
    assert.ok(events.some(event => /Completed in UpKeep \(#00018/.test(event.what)))

    const corrected = await preview('work', spreadsheet, {assetMapping:{'unknown-asset':asset}})
    assert.deepEqual(corrected.rejected, [])
    const correctedJob = await apply(corrected)
    const [resolved] = await rowsFor(correctedJob)
    assert.equal(resolved.value.sourceId, '00019', 'a rejected source can be mapped and imported after a partial apply')
    assert.equal((await h.api(`work/${resolved.targetId}`, lead)).status, 'in_progress')
    assert.equal(await apply(corrected), correctedJob, 'replay returns the same job')
    const changedRows = workRows.map(row => [...row])
    changedRows[0][2] = 'In Progress'
    const changed = await preview('work', file('changed-work.xlsx', workbook([workHeader, ...changedRows])), {assetMapping:{'unknown-asset':asset}})
    assert.match(changed.rejected[0].reason, /00017 was already imported with different values/)

    const browser = await chromium.launch({headless:true, args:['--no-sandbox']})
    try {
      const context = await browser.newContext({ignoreHTTPSErrors:true})
      await context.addCookies(lead.split('; ').map(pair => {
        const split = pair.indexOf('=')
        return {name:pair.slice(0, split), value:pair.slice(split + 1), url:h.origin}
      }))
      const moveIn = await context.newPage()
      await moveIn.goto(h.origin + '/app/move-in')
      await moveIn.getByLabel('Records in this UpKeep file').selectOption('pms')
      await moveIn.getByLabel('UpKeep export', {exact:true}).setInputFiles({name:'upkeep-pms.csv', mimeType:'text/csv', buffer:Buffer.from(pm)})
      await moveIn.getByRole('button', {name:'Preview UpKeep export'}).click()
      await moveIn.getByRole('heading', {name:'UpKeep preview'}).waitFor()
      assert.match(await moveIn.getByRole('table', {name:'UpKeep errors'}).innerText(), /Unresolved UpKeep checklist: legacy-checklist/)
      assert.equal((await h.api('schedules', lead)).length, 0)
      await moveIn.getByText('Map assets, assignees, teams and checklists', {exact:true}).click()
      await moveIn.getByLabel('Checklist: legacy-checklist').selectOption(checklist)
      await moveIn.getByRole('button', {name:'Review mappings'}).click()
      await moveIn.getByRole('cell', {name:'PM · paused'}).waitFor()
      assert.match(await moveIn.getByRole('table', {name:'UpKeep errors'}).innerText(), /Only UpKeep calendar schedules/)
      await moveIn.getByRole('button', {name:'Apply accepted rows'}).click()
      await moveIn.waitForURL(url => url.pathname === '/app/move-in')
      await moveIn.getByText('UpKeep · upkeep-pms.csv · pms', {exact:true}).waitFor()
    } finally { await browser.close() }

    const pmJob = (await journal()).find(job => job.namespace === 'upkeep' && job.entity === 'pms').id
    const [schedule] = await h.api('schedules', lead)
    assert.deepEqual([schedule.title, schedule.asset_id, schedule.every_days, schedule.next_due_date, schedule.active],
      ['Inspect condenser', asset, 14, '2026-04-20', 0])
    const [pmRow] = await rowsFor(pmJob)
    assert.equal(pmRow.value.sourceId, '00027', 'PM uses schedule ID, not template ID')
    assert.equal(pmRow.value.source.Paused, 'No', 'the original source state is retained')
    const pmPreview = await preview('pms', file('upkeep-pms.csv', pm), {checklistMapping:{'legacy-checklist':checklist}})
    assert.equal(await apply(pmPreview), pmJob)
    assert.deepEqual((await h.api('workorders.generate', lead, {})).created, [], 'an overdue imported PM does not generate work')
    assert.equal(await apply(assetPreview), assetJob)
    assert.equal((await h.api('assets', lead)).length, 1)
    assert.equal((await h.api('schedules', lead)).length, 1)
    assert.equal((await h.api('work', lead)).length, 2)
    assert.equal((await h.api(`assets/${asset}/history`, lead)).events.filter(event => event.kind === 'history').length, 1)
    const denied = await h.raw(`/app/move-in/reconciliation/${pmJob}`, {cookie:tech})
    assert.equal(denied.status, 403)
    console.log('MIG-003 UpKeep CSV/XLSX review, source reconciliation, corrected links, paused calendar PMs and replay passed')
  } finally { await h.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await upkeepMigrationJourney()
