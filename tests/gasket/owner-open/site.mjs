// Read the local D1 state without writing a session, grant or confirmation.
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const site = 'Ridgeway Machine Works'
export function snapshot(state, demo, expectedSite = demo ? 'Hollis Stamping & Coating, Dayton' : site) {
  const directory = join(state, 'v3/d1/miniflare-D1DatabaseObject')
  const sites = []
  for (const file of readdirSync(directory).filter(name => name.endsWith('.sqlite'))) {
    const db = new DatabaseSync(join(directory, file), { readOnly: true })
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
      assert.equal(row.site, expectedSite)
      sites.push({ ...row })
    } finally { db.close() }
  }
  assert.equal(sites.length, 1)
  return sites[0]
}
