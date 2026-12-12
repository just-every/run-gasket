import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

export const site = 'Ridgeway Machine Works'
export function ledger(state, demo) {
  const directory = join(state, 'v3/d1/miniflare-D1DatabaseObject')
  const rows = []
  for (const name of readdirSync(directory).filter(file => file.endsWith('.sqlite'))) {
    const db = new DatabaseSync(join(directory, name), { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout=2000')
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='oa_owner_signins'").get()) continue
      const row = db.prepare(`SELECT
        (SELECT count(*) FROM oa_first_run WHERE singleton=1) AS initialized,
        (SELECT name FROM gk_site WHERE singleton=1) AS site,
        (SELECT count(*) FROM sqlite_master WHERE name='rer_demo') AS demo,
        (SELECT count(*) FROM oa_auth_audit WHERE action='owner:signin-link') AS audit,
        (SELECT count(*) FROM oa_step_up_challenges WHERE action='owner:signin-link' AND consumed_at IS NOT NULL) AS proof`).get()
      assert.equal(row.initialized, 1)
      assert.equal(row.demo, Number(demo))
      assert.equal(row.site, demo ? 'Hollis Stamping & Coating, Dayton' : site)
      rows.push({ ...row })
    } finally { db.close() }
  }
  assert.equal(rows.length, 1)
  return rows[0]
}
