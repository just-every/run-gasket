// Exercise the built Gasket worker on cloned, migrated D1 installations. Each
// owner's mutation happens before the first request can create a starter.
import assert from 'node:assert/strict'
import { emittedWorker } from './emitted-worker.mjs'
import { migratedInstallation } from './gasket/installation.mjs'

const rows = async (db, table) => (await db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()).results
const extra = "INSERT INTO gk_codes (id,kind,key,label,position,revision,created_at) VALUES ('risk:local','risk','local','Local',1,1,0)"
const scenarios = [
  ['fresh', []],
  ['edit', ["UPDATE gk_automation_rules SET paused=1,reason='Owner pause' WHERE id='chase'"]],
  ['removal', ["DELETE FROM gk_automation_rules WHERE id='pm'"]],
  ['extra row', [extra]],
  ['same-count replacement', ["DELETE FROM gk_codes WHERE id='criticality:normal'", extra]],
]
const bootstrap = async db => Promise.all(['gk_automation_rules', 'gk_codes', 'gk_language_settings', 'gk_planning_state'].map(table => rows(db, table)))
const health = async worker => {
  const response = await worker.request('/health')
  assert.equal(response.status, 200)
  assert.equal((await response.json()).ok, true)
}

for (const [name, edits] of scenarios) {
  const install = await migratedInstallation()
  const open = () => emittedWorker({ MAIL_PROVIDER: 'none' }, { installation: install.root })
  let worker
  try {
    worker = await open()
    let db = await worker.database()
    assert.equal((await rows(db, 'gk_work_templates')).length, 0)
    if (edits.length) await db.batch(edits.map(sql => db.prepare(sql)))
    const before = await bootstrap(db)
    await Promise.all([health(worker), health(worker)])
    await health(worker)
    const templates = await rows(db, 'gk_work_templates')
    assert.deepEqual(templates.map(t => [t.id, t.name, t.revision]), edits.length ? [] :
      [['starter-asset-register-walkthrough', 'Asset register walk-through', 1]])
    assert.deepEqual(await bootstrap(db), before)
    const decision = await rows(db, 'rer_first_run')
    assert.deepEqual(decision.map(row => row.hash), ['starter-v1'])
    const provenance = await rows(db, 'rer_first_run_rows')
    assert.deepEqual(provenance.map(row => row.name), edits.length ? [] : ['gk_work_templates'])

    await worker.close()
    worker = undefined
    worker = await open()
    db = await worker.database()
    await health(worker)
    assert.deepEqual(await rows(db, 'gk_work_templates'), templates)
    assert.deepEqual(await rows(db, 'rer_first_run'), decision)
    assert.deepEqual(await rows(db, 'rer_first_run_rows'), provenance)
    assert.deepEqual(await bootstrap(db), before)
    console.log(`First content passed: ${name}, repeat health and cold reopen`)
  } finally {
    await worker?.close()
    await install.remove()
  }
}
