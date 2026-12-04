import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import type { Bindings } from '../auth.server'
import firstRun from '../first-run.json'
import { one, stmt } from './core'
import { isTimeZone } from './dates'

const declaration: { takes: object; content?: FirstRunContent; contentNameAssumed?: boolean } = firstRun
export const companyContent = declaration.contentNameAssumed ? undefined : declaration.content

export async function applyCompanySite(env: Bindings, content: FirstRunContent) {
  const name = typeof content.name === 'string' ? content.name.trim() : ''
  if (!name) return
  const zone = content.timeZone
  if (name.length > 120 || typeof zone !== 'string' || zone.length > 64 || !isTimeZone(zone)) {
    throw new Error('The first maintenance site needs a name of up to 120 characters and a valid time zone.')
  }

  const at = Date.now()
  // The audit entry follows only our insert, even if another isolate or the
  // owner configured the site while setup was starting.
  await env.DB.batch([
    stmt(env, `INSERT INTO gk_site (singleton, name, timezone, created_at, updated_at)
      SELECT 1, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM gk_audit WHERE action = 'site.initialize')
      ON CONFLICT(singleton) DO NOTHING`, name, zone, at, at),
    stmt(env, `INSERT INTO gk_audit (at, actor, role, action, subject, detail)
      SELECT ?, 'installer', 'installer', 'site.initialize', 'site', ? WHERE changes() = 1`,
      at, JSON.stringify({ name, timezone: zone, source: 'company answers' })),
  ])
}

/** Company setup opens a workspace only after the ordinary owner claim. */
export async function companySiteReady(env: Bindings) {
  if (env.RER_DEMO === '1') return false
  return Boolean(await one(env, `SELECT 1 FROM oa_bootstrap
    WHERE singleton = 1 AND EXISTS (SELECT 1 FROM gk_site WHERE singleton = 1)
      AND EXISTS (SELECT 1 FROM gk_audit WHERE action = 'site.initialize')`))
}
