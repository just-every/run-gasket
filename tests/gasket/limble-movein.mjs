import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { file, harness } from './harness.mjs'

const filename = 'limble-asset-list.xlsx'
const pagePath = '/app/move-in/limble'
const workbook = await readFile(new URL(`./fixtures/${filename}`, import.meta.url))
const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const previewInput = { assets: file(filename, workbook, xlsxType), defaultLocation: 'North plant' }
const applyInput = preview => ({ ...preview.carry, fingerprint: preview.fingerprint })

export async function limbleMoveInJourney() {
  const company = await harness()
  try {
    const owner = await company.owner()
    await company.api('site.configure', owner, { name: 'North Plant Maintenance', timezone: 'America/Chicago' })
    await company.api('access.give', owner, { name: 'Lina Lead', email: 'lina@example.test', role: 'lead' })
    const lead = await company.signIn('lina@example.test')
    await company.api('access.give', owner, { name: 'Morgan Maintainer', email: 'morgan@example.test', role: 'maintainer' })
    const maintainer = await company.signIn('morgan@example.test')

    const more = await company.raw('/app/more', { cookie: lead })
    assert.match(await more.text(), /href="\/app\/move-in\/limble"/)
    const moveInPage = await company.raw(pagePath, { cookie: lead })
    assert.equal(moveInPage.status, 200)
    assert.match(await moveInPage.text(), /Move in from Limble/)
    const wrongFile = await company.api('limble.preview', lead, { assets: file('sample.csv', 'Asset Name,Parent Asset\nPump,0\n') }, 400)
    assert.match(wrongFile.error, /Asset To Update/)
    const withoutLocation = await company.api('limble.preview', lead, { assets: previewInput.assets })
    assert.equal(withoutLocation.accepted.length, 0)
    assert.match(withoutLocation.rejected[0].reason, /default location/)
    await company.api('limble.preview', undefined, previewInput, 401)
    await company.api('limble.preview', maintainer, previewInput, 403)

    const form = new FormData()
    form.set('assets', new File([workbook], filename, { type: xlsxType }))
    form.set('defaultLocation', previewInput.defaultLocation)
    const reviewPage = await company.raw(`${pagePath}/preview`, { cookie: lead, form })
    assert.equal(reviewPage.status, 200)
    const reviewHtml = await reviewPage.text()
    assert.match(reviewHtml, /12 new · 0 already imported · 4 rejected/)
    assert.match(reviewHtml, /Duplicate Limble asset ID 740211/)
    assert.match(reviewHtml, /Manually Associated Parts/)
    assert.match(reviewHtml, /Retained in the original export only/)
    const preview = await company.api('limble.preview', lead, previewInput)
    assert.equal(preview.accepted.length, 12)
    assert.equal(preview.sourceSha256, createHash('sha256').update(workbook).digest('hex'))
    assert.ok(preview.attention.some(item => item.field === 'Manually Associated Parts' && /original export only/.test(item.reason)))
    assert.deepEqual(preview.rejected.map(row => row.row), [14, 15, 16, 17])
    assert.match(preview.rejected[1].reason, /Asset Name/)
    assert.match(preview.rejected[2].reason, /numeric Limble asset ID/)
    assert.deepEqual(await company.api('assets', owner), [], 'preview writes no assets')
    await company.api('limble.apply', maintainer, applyInput(preview), 403)
    await company.api('limble.apply', owner, { ...applyInput(preview), defaultLocation: 'Changed after review' }, 409)

    const other = await harness()
    try {
      const otherOwner = await other.owner()
      await other.api('site.configure', otherOwner, { name: 'South Plant Maintenance', timezone: 'America/Phoenix' })
      await other.api('limble.apply', otherOwner, applyInput(preview), 409)
      assert.deepEqual(await other.api('assets', otherOwner), [])

      const saved = await company.submit('limble.apply', lead, applyInput(preview), pagePath)
      assert.equal(saved.pathname, pagePath)
      const assets = await company.api('assets', owner)
      assert.equal(assets.length, 12)
      const compressor = await company.api(`assets/${assets.find(asset => asset.tag === 'LIM-740211').id}`, owner)
      assert.deepEqual([compressor.name, compressor.location, compressor.serial, compressor.model, compressor.category],
        ['Compressor, north bay', 'North plant', '000812', 'GA 22', 'Air systems'])
      assert.match(compressor.notes, /Label reads "AIR, NORTH"\.\nCheck after shutdown\./)
      assert.equal(compressor.hierarchy.parent.tag, 'LIM-740225')
      assert.equal(compressor.hierarchy.level, 'component')
      assert.match(compressor.notes, /Limble Purchase Date: 7-5-21/)
      const pump = await company.api(`assets/${assets.find(asset => asset.tag === 'LIM-740212').id}`, owner)
      assert.equal(pump.name, 'Pompe d’eau — réserve')
      assert.match(pump.notes, /Limble Up\/Down: Down/)
      const chiller = await company.api(`assets/${assets.find(asset => asset.tag === 'LIM-740215').id}`, owner)
      assert.match(chiller.notes, /Limble Purchase Date: 2022-06-10/)

      const repeated = await company.api('limble.preview', owner, previewInput)
      assert.equal(repeated.fingerprint, preview.fingerprint)
      assert.ok(repeated.accepted.every(row => row.alreadyImported))
      const job = await company.api('limble.apply', owner, applyInput(repeated))
      assert.equal(job.state, 'completed')
      const originalPath = `${pagePath}/${job.job}/original`
      const original = await company.raw(originalPath, { cookie: lead })
      assert.equal(original.status, 200)
      assert.equal(original.headers.get('cache-control'), 'private, no-store')
      assert.deepEqual(Buffer.from(await original.arrayBuffer()), workbook)
      assert.equal((await company.raw(originalPath, { cookie: maintainer })).status, 403)
      assert.equal((await other.raw(originalPath, { cookie: otherOwner })).status, 404)
      const audit = await company.raw('/app/audit?action=limble.apply', { cookie: owner })
      assert.match(await audit.text(), /Started a Limble move-in/)
      assert.deepEqual(await company.api('limble.apply', lead, applyInput(repeated)), job)
      assert.equal((await company.api('assets', owner)).length, 12)

      await other.api('limble.job', otherOwner, { job: job.job, action: 'undo' }, 404)
      const independentPreview = await other.api('limble.preview', otherOwner, { ...previewInput, defaultLocation: 'South plant' })
      assert.ok(independentPreview.accepted.every(row => !row.alreadyImported))
      await other.api('limble.apply', otherOwner, applyInput(independentPreview))
      assert.ok((await other.api('assets', otherOwner)).every(asset => asset.location === 'South plant'))
      assert.ok((await company.api('assets', owner)).every(asset => asset.location === 'North plant'))

      const laterCsv = [
        'Asset To Update (AssetID or Asset Name),Asset Name,Location,Serial Number,Parent Asset ID',
        '740211,Renamed in Limble,Old workshop,000812,0',
        '740227,"Reducer, line 4",Assembly,000311,740211',
      ].join('\r\n')
      const later = await company.api('limble.preview', owner, { assets: file('later-asset-list.csv', laterCsv) })
      assert.deepEqual(later.accepted.map(row => [row.tag, row.alreadyImported]), [['LIM-740227', false]])
      assert.deepEqual(later.rejected.map(row => row.row), [2])
      assert.match(later.rejected[0].reason, /already imported with different source values/)
      const laterJob = await company.api('limble.apply', owner, applyInput(later))
      assert.equal(laterJob.state, 'completed')
      const withNew = await company.api('assets', owner)
      assert.equal(withNew.length, 13)
      assert.equal(withNew.find(asset => asset.tag === 'LIM-740211').name, compressor.name)
      const reducer = withNew.find(asset => asset.tag === 'LIM-740227')
      assert.deepEqual([reducer.name, reducer.location, reducer.serial], ['Reducer, line 4', 'Assembly', '000311'])
      assert.equal(reducer.parent_id, compressor.id)
      assert.deepEqual(await company.api('limble.apply', owner, applyInput(later)), laterJob)

      const refusal = await company.api('limble.job', lead, { job: job.job, action: 'undo' }, 409)
      assert.equal(refusal.error, 'undo_blocked')
      assert.ok(refusal.detail.blockers.some(blocker => blocker.asset === 'LIM-740211'))
      assert.equal((await company.api('assets', owner)).length, 13)
      const blockedPage = await company.raw(pagePath, { cookie: lead })
      assert.equal(blockedPage.status, 200)
      const journal = (await blockedPage.text()).split('Limble journal').at(-1).replace(/<[^>]*>/g, '')
      assert.match(journal, /LIM-740211: Later Gasket records depend on this asset/)

      assert.equal((await company.api('limble.job', owner, { job: laterJob.job, action: 'undo' })).state, 'undone')
      assert.equal((await company.api('assets', owner)).length, 12)
      assert.equal((await company.api('limble.job', owner, { job: job.job, action: 'undo' })).state, 'undone')
      assert.deepEqual(await company.api('assets', owner), [])
      assert.equal((await other.api('assets', otherOwner)).length, 12)

      const inspectionZone = (await company.api('customfield.save', owner, {
        entityType: 'asset', scope: 'organization', name: 'Inspection Zone', type: 'text',
      })).id
      const graph = [
        'Asset ID,Asset Name,Location,Parent Asset ID,Inspection Zone',
        '8101,First,South,8102,',
        '',
        '8102,Second,South,8101,',
        '8103,Missing parent,South,8199,',
        '8104,Self parent,South,8104,',
        '8105,Rejected ancestor,South,8103,',
        // The root appears after its children and requires a later apply checkpoint.
        ...Array.from({ length: 75 }, (_, n) => `${8200 + n},Component ${n},South,8299,Zone 3`),
        '8299,Assembly,South,,',
      ].join('\r\n')
      const graphPreview = await company.api('limble.preview', lead, { assets: file('hierarchy.csv', graph) })
      assert.deepEqual(graphPreview.rejected.map(row => row.row), [2, 4, 5, 6, 7])
      assert.match(graphPreview.rejected[0].reason, /cycle/)
      assert.match(graphPreview.rejected[2].reason, /missing or rejected/)
      assert.equal(graphPreview.accepted.length, 76)
      const graphJob = await company.api('limble.apply', lead, applyInput(graphPreview))
      assert.equal(graphJob.state, 'applying')
      const partiallyApplied = await company.api('assets', owner)
      assert.ok(partiallyApplied.length > 0 && partiallyApplied.length < 76)
      const root = partiallyApplied.find(asset => asset.tag === 'LIM-8299')
      assert.ok(root)
      assert.ok(partiallyApplied.filter(asset => asset.id !== root.id).every(asset => asset.parent_id === root.id))
      const partialReplay = await company.api('limble.preview', lead, { assets: file('hierarchy.csv', graph) })
      assert.equal(partialReplay.fingerprint, graphPreview.fingerprint)
      let progress = graphJob
      for (let i = 0; i < 10 && progress.state !== 'completed'; i++) {
        progress = await company.api('limble.job', lead, { job: graphJob.job, action: 'resume' })
      }
      assert.equal(progress.state, 'completed')
      const landed = await company.api('assets', owner)
      assert.equal(landed.length, 76)
      const component = await company.api(`assets/${landed.find(asset => asset.tag === 'LIM-8200').id}`, owner)
      assert.equal(component.customFields.find(field => field.id === inspectionZone).value, 'Zone 3')
      let reversal = await company.api('limble.job', lead, { job: graphJob.job, action: 'undo' })
      for (let i = 0; i < 10 && reversal.state !== 'undone'; i++) {
        reversal = await company.api('limble.job', lead, { job: graphJob.job, action: 'resume' })
      }
      assert.equal(reversal.state, 'undone')
      assert.deepEqual(await company.api('assets', owner), [])
      const retry = await company.api('limble.apply', lead, applyInput(graphPreview))
      assert.notEqual(retry.job, graphJob.job, 'applying after undo creates a fresh job')
      let rollback = await company.api('limble.job', lead, { job: retry.job, action: 'rollback' })
      for (let i = 0; i < 10 && rollback.state !== 'rolled_back'; i++) {
        rollback = await company.api('limble.job', lead, { job: retry.job, action: 'resume' })
      }
      assert.equal(rollback.state, 'rolled_back')
      assert.deepEqual(await company.api('assets', owner), [])
    } finally {
      await other.close()
    }
  } finally {
    await company.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await limbleMoveInJourney()
  console.log('Limble asset move-in passed')
}
