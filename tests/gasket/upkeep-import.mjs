import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { file, harness } from './harness.mjs'

export async function upkeepImportJourney() {
  const clockInstant = Date.parse('2027-03-07T13:59:00Z')
  const h = await harness({ clockInstant, bindings: { OWNER_EMAIL: 'owner@north.example.test' } })
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'North Works', timezone: 'America/New_York' })
    const existing = (await h.api('asset.create', owner, { name: 'Local pump', tag: 'IN-USE', location: 'Utilities Hall' })).id
    await h.api('access.give', owner, { name: 'Maintenance lead', email: 'lead@north.example.test', role: 'lead' })
    await h.api('access.give', owner, { name: 'Technician', email: 'tech@north.example.test', role: 'maintainer' })
    const importer = await h.signIn('lead@north.example.test'), technician = await h.signIn('tech@north.example.test')
    const planned = (await h.api('site.create', owner, { name: 'Future site', timezone: 'UTC' })).id
    const csv = await readFile(new URL('./fixtures/upkeep-assets.csv', import.meta.url), 'utf8')
    const filename = 'UpKeep-Assets.csv'
    const upload = { entity: 'upkeep-assets', spreadsheet: file(filename, csv, 'text/csv') }
    const moveIn = await h.raw('/app/move-in', { cookie: importer })
    assert.equal(moveIn.status, 200)
    assert.match(await moveIn.text(), /Preview UpKeep assets/)
    const form = new FormData()
    form.set('entity', upload.entity)
    form.set('spreadsheet', new File([csv], filename, { type: 'text/csv' }))
    const previewPage = await h.raw('/app/move-in/spreadsheet-preview', { cookie: importer, form })
    assert.equal(previewPage.status, 200)
    const previewHtml = await previewPage.text()
    assert.match(previewHtml, /9 accepted · 11 rejected/)
    assert.match(previewHtml, /These columns stay in the private reconciliation record/)

    await h.api('spreadsheet.preview', null, upload, 401)
    await h.api('spreadsheet.preview', technician, upload, 403)
    const wrongFile = await h.api('spreadsheet.preview', importer, {
      ...upload, spreadsheet: file('other.csv', 'Source ID,Name,Location\n0001,Valve,Floor\n'),
    }, 400)
    assert.match(wrongFile.error, /requires Asset ID and Name columns/)
    const preview = await h.api('spreadsheet.preview', importer, upload)
    assert.equal(preview.counts.input, 20)
    assert.equal(preview.accepted.length, 9)
    assert.equal(preview.upkeepReview.sourceSha256, createHash('sha256').update(csv).digest('hex'))
    assert.deepEqual(preview.upkeepReview.sourceOnlyColumns,
      ['Check In Procedure', 'Check out Procedure', 'Purchase Price', 'Team Name', 'Track Check Ins/Outs', 'Useful Life', 'Worker Email'])
    assert.match(preview.attention.find(item => item.location === 'CSV row 15').reason, /Needs Repair/)
    const rejections = new Map(preview.rejected.map(row => [Number(row.location.split(' ').at(-1)), row.reason]))
    assert.equal(rejections.size, 11)
    for (const [row, message] of [
      [7, /tag already used/], [8, /Duplicate UpKeep Asset ID.*row 3/], [9, /Location Name is required/],
      [10, /Service Date must be a valid UpKeep date/], [11, /Missing123 is missing/], [12, /cycle/], [13, /cycle/],
      [14, /UpKeep Asset ID/], [18, /UkA1000005 is missing, ambiguous or was rejected/], [20, /Service Date is before Purchase Date/], [21, /Name is required/],
    ]) assert.match(rejections.get(row), message)
    assert.deepEqual((await h.api('assets', owner)).map(row => row.id), [existing], 'preview writes no asset')
    assert.deepEqual((await h.api('spreadsheet-imports', owner)).jobs, [], 'preview writes no import job')

    const apply = { ...preview.carry, fingerprint: preview.fingerprint }
    const wrongSite = await h.raw('/api/gasket/spreadsheet.apply', { cookie: owner, body: apply, headers: { 'x-gasket-site': planned } })
    assert.equal(wrongSite.status, 409)
    assert.equal((await wrongSite.json()).error, 'site_not_operational')
    await h.api('spreadsheet.apply', technician, apply, 403)
    const differentBytes = await h.api('spreadsheet.apply', importer, {
      ...apply, spreadsheet_b64: Buffer.from(csv.replace('North chiller assembly', 'Different chiller')).toString('base64'),
    }, 409)
    assert.equal(differentBytes.error, 'reviewed_fingerprint_changed')
    assert.deepEqual((await h.api('assets', owner)).map(row => row.id), [existing])

    const applyUrl = await h.submit('spreadsheet.apply', importer, apply, '/app/move-in')
    assert.equal(applyUrl.pathname, '/app/move-in')
    const [firstJob] = (await h.api('spreadsheet-imports', importer)).jobs
    const first = {job:firstJob.id,state:firstJob.state}
    assert.equal(first.state, 'completed')
    const imported = new Map(preview.accepted.map(row => [row.sourceId, row.targetId]))
    const asset = id => h.api(`assets/${imported.get(id)}`, owner)
    const motor = await asset('UkC1000001')
    assert.deepEqual([motor.tag, motor.name, motor.location, motor.serial, motor.model, motor.category, motor.custodian],
      ['00004012', 'Étage 2, "Nord" motor', 'Usine Montréal, Nord', 'SN-0102', 'M-47', 'Motor', null])
    assert.match(motor.notes, /verify "RUN" lamp\.\nUse the insulated test leads\./)
    assert.deepEqual([motor.level, motor.parent_id], ['component', imported.get('UkA1000001')])
    assert.deepEqual((await asset('UkC1000002')).hierarchy.path.map(parent => parent.id), [imported.get('UkA1000001'), motor.id])
    assert.deepEqual([motor.lifecycle.facts.purchased_on, motor.lifecycle.facts.commissioned_on, motor.lifecycle.facts.warranty_until],
      ['2023-03-07', '2023-03-08', '2028-03-07'])
    assert.equal((await asset('0000073201')).lifecycle.facts.purchased_on, '2024-02-29')
    const pump = await asset('UkA1000003')
    assert.deepEqual([pump.tag, pump.serial, pump.model, pump.lifecycle.facts], ['UK-UkA1000003', '001440', null, null])
    const status = await asset('UkA1000009')
    assert.match(status.notes, /Status: Needs Repair/)
    assert.equal(status.status, 'in_service')
    const reconciliation = await h.api(`spreadsheet-imports/${first.job}/rows`, importer)
    assert.deepEqual(reconciliation.review.upkeepReview, preview.upkeepReview)
    assert.deepEqual(reconciliation.review.rejected, preview.rejected)
    assert.deepEqual(new Set(reconciliation.rows.map(row => row.value.sourceId)), new Set(imported.keys()))
    const motorSource = reconciliation.rows.find(row => row.targetId === motor.id).value.source
    assert.equal(motorSource['Worker Email'], 'tech@example.test')
    assert.equal(motorSource['Purchase Date'], '03/07/2023')
    const reconciledHtml = await (await h.raw(`/app/move-in/reconciliation/${first.job}`, { cookie: importer })).text()
    assert.match(reconciledHtml, /Reviewed issues/)
    assert.match(reconciledHtml, /Purchase Price/)
    assert.equal((await h.api('members', owner)).some(member => member.email === 'tech@example.test'), false)
    assert.deepEqual(await h.api('spreadsheet.apply', importer, apply), first, 'replaying the reviewed file returns its existing job')
    const reviewedAgain = await h.api('spreadsheet.preview', importer, upload)
    assert.equal(reviewedAgain.fingerprint, preview.fingerprint)
    assert.equal((await h.api('assets', owner)).length, 10)

    const other = await harness({ clockInstant, bindings: { OWNER_EMAIL: 'owner@south.example.test' } })
    try {
      const otherOwner = await other.owner()
      await other.api('site.configure', otherOwner, { name: 'South Works', timezone: 'UTC' })
      const otherAsset = (await other.api('asset.create', otherOwner, { name: 'South motor', tag: motor.tag, location: 'South Bay' })).id
      await other.api('spreadsheet.apply', importer, apply, 401)
      await other.api(`spreadsheet-imports/${first.job}/rows`, otherOwner, undefined, 404)
      await other.api(`assets/${motor.id}`, otherOwner, undefined, 404)
      assert.deepEqual((await other.api('assets', otherOwner)).map(row => [row.id, row.name]), [[otherAsset, 'South motor']])
      assert.deepEqual((await other.api('spreadsheet-imports', otherOwner)).jobs, [])
    } finally { await other.close() }

    const undo = job => h.api('spreadsheet.job', importer, { job, action: 'undo' })
    let reversed = await undo(first.job)
    for (let attempt = 0; reversed.state === 'undoing' && attempt < 5; attempt++) reversed = await undo(first.job)
    assert.equal(reversed.state, 'undone')
    assert.deepEqual((await h.api('assets', owner)).map(row => row.id), [existing], 'undo removes only the imported hierarchy')
    const second = await h.api('spreadsheet.apply', importer, apply)
    assert.notEqual(second.job, first.job)
    assert.equal(second.state, 'completed')

    const corrected = csv.split('\n').map(line => {
      if (!line.startsWith('UkA1000005,')) return line
      const cells = line.split(',')
      cells[8] = 'Utilities Hall'
      return cells.join(',')
    }).join('\n').replace('Water treatment skid', 'Changed source skid name')
    const correction = await h.api('spreadsheet.preview', importer, {
      ...upload, spreadsheet: file(filename, corrected, 'text/csv'),
    })
    assert.deepEqual(new Set(correction.accepted.map(row => row.sourceId)), new Set(['UkA1000005','UkC1000012']))
    assert.match(correction.rejected.find(row => row.location === 'csv row 5').reason, /already imported with different values/)
    assert.equal(correction.attention.filter(row => row.reason.includes('already imported')).length, 8)
    const correctionJob = await h.api('spreadsheet.apply', importer, { ...correction.carry, fingerprint: correction.fingerprint })
    assert.equal(correctionJob.state, 'completed')
    const fixedPump = correction.accepted.find(row => row.sourceId === 'UkA1000005').targetId
    const fixedChild = correction.accepted.find(row => row.sourceId === 'UkC1000012').targetId
    assert.equal((await h.api(`assets/${fixedChild}`, owner)).parent_id, fixedPump)
    assert.equal((await asset('0000073201')).name, 'Water treatment skid')
    assert.deepEqual(await h.api('spreadsheet.apply', importer, { ...correction.carry, fingerprint: correction.fingerprint }), correctionJob)
    assert.equal((await undo(correctionJob.job)).state, 'undone')
    assert.equal((await h.api('assets', owner)).length, 10)

    const namePreview = await h.api('spreadsheet.preview', importer, {
      ...upload, spreadsheet: file('Name-parents.csv', 'Asset ID,Name,Location Name,Parent Asset Name\nchild,Name-based child,Utilities Hall,Name-based parent\n\nparent,Name-based parent,Utilities Hall,\nunnamed,,Utilities Hall,\n'),
    })
    assert.deepEqual(namePreview.accepted.map(row => row.sourceId), ['parent','child'])
    assert.equal(namePreview.accepted[1].native.parent, namePreview.accepted[0].targetId)
    assert.equal(namePreview.rejected[0].location, 'csv row 5')
    const nameJob = await h.api('spreadsheet.apply', importer, { ...namePreview.carry, fingerprint: namePreview.fingerprint })
    const namedChild = namePreview.accepted[1].targetId
    await h.api('asset.state', importer, { asset: namedChild, state: 'out_of_service', effectiveOn: '2027-03-07T08:00', reason: 'Locked out' })
    const refused = await h.api('spreadsheet.job', importer, { job:nameJob.job, action:'undo' }, 409)
    assert.equal(refused.error, 'native_edit_conflict')
    assert.equal((await h.api(`assets/${namedChild}`, owner)).status, 'out_of_service')
    assert.equal((await h.api(`assets/${namedChild}`, owner)).parent_id, namePreview.accepted[0].targetId)

    const nativeChild = (await h.api('asset.create', owner, {
      name: 'New local screen', tag: 'NEW-SCREEN', location: motor.location, level: 'component', parent: motor.id,
    })).id
    const blocked = await h.raw('/api/gasket/spreadsheet.job', { cookie: importer, body: { job: second.job, action: 'undo' } })
    assert.equal(blocked.status, 409)
    assert.equal((await h.api(`assets/${nativeChild}`, owner)).parent_id, motor.id)
  } finally { await h.close() }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await upkeepImportJourney()
  console.log('UpKeep asset CSV move-in passed')
}
