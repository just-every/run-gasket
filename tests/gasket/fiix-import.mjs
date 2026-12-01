import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { file, harness } from './harness.mjs'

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
    await company.api('access.give', owner, { name: 'Lee Lead', email: 'lead@example.test', role: 'lead' })
    const lead = await company.signIn('lead@example.test')
    await company.api('fiix.preview', tech, input, 403)
    await company.api('fiix-imports', tech, undefined, 403)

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
    assert.match(preview.sourceSha256, /^[a-f0-9]{64}$/)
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
    const browserPreview = await company.raw('/app/move-in/fiix/preview', { cookie: owner, form })
    assert.equal(browserPreview.status, 200)
    const html = await browserPreview.text()
    assert.match(html, /11 to create · 0 already imported · 5 rejected/)
    assert.match(html, /Fields to review/)
    assert.match(html, /Vendors/)
    assert.match(html, /Convoyeur &quot;Nord&quot;, ligne A/)
    assert.match(html, /action="\/app\/do\/fiix.apply"/)
    const browserFields = Object.fromEntries([...html.matchAll(/name="(assets_b64|assets_name|defaultLocation|fingerprint)" value="([^"]*)"/g)].map(([, key, value]) => [key, value]))
    assert.equal(browserFields.fingerprint, preview.fingerprint)
    assert.equal((await company.submit('fiix.apply', owner, browserFields, '/app/move-in/fiix')).pathname, '/app/move-in/fiix')

    const { jobs } = await company.api('fiix-imports', owner)
    assert.equal(jobs.length, 1)
    const job = jobs[0].id
    assert.equal(jobs[0].state, 'completed')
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
    await other.api(`assets/${conveyor.id}`, otherOwner, undefined, 404)
    assert.equal((await other.raw('/api/gasket/fiix-imports', { cookie: owner })).status, 401)
    assert.deepEqual((await other.api('fiix-imports', otherOwner)).jobs, [])
    assert.deepEqual(await other.api('assets', otherOwner), [])

    assert.equal((await company.api('fiix.job', owner, { job, action: 'undo' })).state, 'undone')
    assert.deepEqual((await company.api('assets', owner)).map(row => row.tag), ['FIX-013', 'exist-01'])
  } finally {
    await Promise.all([company.close(), other.close()])
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await fiixImportJourney()
  console.log('Fiix asset CSV move-in passed')
}
