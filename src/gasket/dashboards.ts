import type { Bindings } from '../auth.server'
import { capabilitySql, requireCapability, type Actor } from './actor'
import { badActors } from './bad-actors'
import { all, commit, guard, insist, newId, now, one, stmt } from './core'
import { addDays, daysBetween, isDate, localNow } from './dates'
import type { Input } from './input'
import { performance } from './performance'
import { site } from './site'

type SavedDashboard = { id: string; name: string; from: string; to: string }
const DASHBOARDS = `SELECT id, name, from_day AS "from", to_day AS "to"
  FROM gk_maintenance_dashboards WHERE site_id = 'primary' AND owner_id = ?`

function dashboardRange(actor: Actor, from: string, to: string) {
  insist(isDate(from) && isDate(to) && from <= to && daysBetween(from, to) <= 366 &&
    `${from}T00:00` < localNow(actor.zone), 'invalid_period')
  return { from, to }
}

export async function saveDashboard(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'board.read')
  insist(await site(env), 'site_not_set_up', 409)
  input.only(['name', 'from', 'to', 'returnTo'])
  const name = input.text('name', { max: 100 })
  const { from, to } = dashboardRange(actor, input.text('from', { max: 10 }), input.text('to', { max: 10 }))
  const id = newId()
  const admission = capabilitySql(actor.sessionId, 'board.read')
  await commit(env, [
    guard(env, 'stale', admission.sql, ...admission.params),
    stmt(env, `INSERT INTO gk_maintenance_dashboards (id, site_id, owner_id, name, from_day, to_day, created_at)
      VALUES (?, 'primary', ?, ?, ?, ?, ?)`, id, actor.id, name, from, to, now()),
  ], { actor: actor.id, action: 'dashboard.save', subject: id, detail: { from, to } })
  return { id }
}

export async function maintenanceDashboard(env: Bindings, actor: Actor, url: URL, id: string) {
  requireCapability(actor, 'board.read')
  const saved = id ? await one<SavedDashboard>(env, `${DASHBOARDS} AND id = ?`, actor.id, id) : null
  if (id) insist(saved, 'dashboard_not_found', 404)

  const to = url.searchParams.get('to') || actor.today
  insist(saved || isDate(to), 'invalid_period')
  const range = saved ?? dashboardRange(actor, url.searchParams.get('from') || addDays(to, -29), to)
  const params = new URLSearchParams({ from: range.from, to: range.to })
  const site = url.searchParams.get('site')
  if (site) params.set('site', site)
  const reportUrl = new URL(`?${params}`, url)
  const [pm, downtime, dashboards] = await Promise.all([
    performance(env, actor, reportUrl),
    badActors(env, actor, reportUrl),
    saved ? [] : all<SavedDashboard>(env, `${DASHBOARDS} ORDER BY created_at DESC, id`, actor.id),
  ])
  return { saved, dashboards, site: pm.site, from: pm.from, to: pm.to, compliance: pm.compliance, downtime, computedAt: now() }
}
