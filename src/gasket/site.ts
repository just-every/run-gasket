// Clause 1: the one site and the people with access to it. Sign-in accounts are
// Base operator-auth operators (all 'member' except the owner); the Gasket role
// lives in gk_members and is checked by every handler.
import { operatorAuth, type Bindings } from '../auth.server'
import { ROLES, can, capabilitySql, requireCapability, type Actor } from './actor'
import { all, commit, guard, insist, newId, now, one, stmt } from './core'
import { isTimeZone } from './dates'
import type { Input } from './input'

export async function site(env: Bindings) {
  return await one<{ name: string; timezone: string; lead_days: number; technician_create_work: number; count_approval_cents: number }>(env, 'SELECT name, timezone, lead_days, technician_create_work, count_approval_cents FROM gk_site WHERE singleton = 1')
}

/**
 * FIELD-009: creating work is a default right of the technician (maintainer) role that the owner turns off, and back on,
 * for the site; while it is off every create door refuses a technician. Leads and the owner always create work.
 */
export async function createsWork(env: Bindings, actor: Actor) {
  if (!can(actor, 'work.create')) return false
  return actor.role !== 'maintainer' || (await site(env))?.technician_create_work !== 0
}

export async function setTechnicianWork(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'site.manage')
  const current = await site(env)
  insist(current, 'site_not_set_up', 409)
  const allowed = input.flag('allowed')
  insist(Boolean(current.technician_create_work) !== allowed, 'unchanged', 409)
  await commit(env, [stmt(env, 'UPDATE gk_site SET technician_create_work = ?, updated_at = ? WHERE singleton = 1', allowed ? 1 : 0, now())],
    { actor: actor.id, action: 'site.technicianwork', subject: 'site', detail: { site: current.name, allowed } })
  return { allowed }
}

/** PM-001: the site's lead time, the whole days ahead of its due date that calendar PM work is issued. */
export const leadDays = async (env: Bindings) => (await site(env))?.lead_days ?? 7

export async function configureSite(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'site.manage')
  const name = input.text('name', { max: 120 }), timezone = input.text('timezone', { max: 64 })
  insist(isTimeZone(timezone), 'invalid_timezone')
  const lead = input.integer('leadDays', { min: 0, max: 90, optional: true }) ?? await leadDays(env)
  await commit(env, [stmt(env, `INSERT INTO gk_site (singleton, name, timezone, lead_days, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)
    ON CONFLICT(singleton) DO UPDATE SET name = excluded.name, timezone = excluded.timezone, lead_days = excluded.lead_days, updated_at = excluded.updated_at`, name, timezone, lead, now(), now())],
  { actor: actor.id, action: 'site.configure', subject: 'site', detail: { name, timezone, leadDays: lead } })
  return { name, timezone, leadDays: lead }
}

type StaffRole = 'owner' | typeof ROLES[number]

export async function members(env: Bindings) {
  return await all<{ id: string; email: string; name: string; role: StaffRole; status: string }>(env, "SELECT id, email, name, role, status FROM gk_members ORDER BY status, CASE role WHEN 'owner' THEN 0 ELSE 1 END, name")
}

/** People who may be assigned work: active owner, leads and maintainers. */
export async function assignable(env: Bindings) {
  return await all<{ id: string; name: string; role: StaffRole }>(env, "SELECT id, name, role FROM gk_members WHERE status = 'active' AND role IN ('owner', 'lead', 'maintainer') ORDER BY name")
}

async function operatorByEmail(env: Bindings, request: Request, email: string) {
  return (await operatorAuth(env).listOperators(request)).find(operator => operator.email.toLowerCase() === email) ?? null
}

const role = (input: Input) => {
  const value = input.text('role', { max: 20 }) as typeof ROLES[number]
  insist((ROLES as readonly string[]).includes(value), 'invalid_role')
  return value
}

/** Gives a person sign-in access with one role; sends them Base's ordinary invitation. */
export async function giveAccess(env: Bindings, actor: Actor, input: Input, request: Request) {
  requireCapability(actor, 'site.manage')
  const email = input.text('email', { max: 200 }).toLowerCase(), name = input.text('name', { max: 120 }), chosen = role(input)
  insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'invalid_email')
  const member = await one(env, 'SELECT * FROM gk_members WHERE email = ?', email)
  insist(!member || member.status === 'ended', 'already_has_access', 409)
  const auth = operatorAuth(env)
  let operator = await operatorByEmail(env, request, email)
  const invited = !operator
  insist(operator?.role !== 'owner', 'owner_access_fixed', 409)
  if (operator) insist(!await one(env, 'SELECT 1 FROM gk_requester_access WHERE operator_id = ?', operator.id), 'requester_account', 409)
  if (!operator) await auth.invite(request, { email, displayName: name, role: 'member', returnTo: '/app' })
  else if (operator.status === 'inactive') await auth.setOperatorStatus(request, operator.id, 'active')
  operator ??= await operatorByEmail(env, request, email)
  insist(operator && (!member?.operator_id || member.operator_id === operator.id), 'account_mismatch', 409)
  const id = member?.id ?? newId()
  await commit(env, [guard(env, 'requester_account', 'NOT EXISTS(SELECT 1 FROM gk_requester_access WHERE operator_id = ?)', operator.id), member
    ? stmt(env, "UPDATE gk_members SET operator_id = ?, name = ?, role = ?, status = 'active' WHERE id = ?", operator.id, name, chosen, id)
    : stmt(env, "INSERT INTO gk_members (id, operator_id, email, name, role, status, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?)", id, operator.id, email, name, chosen, now())],
  { actor: actor.id, action: 'access.give', subject: id, detail: { email, role: chosen, invited } })
  return { id, email, role: chosen }
}

const privatePortal = "SELECT id, name FROM gk_request_portals WHERE mode='authenticated' AND enabled=1"

export async function requesterAccessSettings(env: Bindings, actor: Actor) {
  requireCapability(actor, 'site.manage')
  return {
    portals: await all<{ id: string; name: string }>(env, `${privatePortal} ORDER BY name, id`),
    requesters: await all(env, `SELECT g.id, g.name, g.ended_at, o.email, p.name AS portal FROM gk_requester_access g
      JOIN oa_operators o ON o.id=g.operator_id JOIN gk_request_portals p ON p.id=g.portal_id ORDER BY g.name, g.id`),
  }
}

export async function inviteRequester(env: Bindings, actor: Actor, input: Input, request: Request) {
  requireCapability(actor, 'site.manage')
  const email = input.text('email', { max: 200 }).toLowerCase(), name = input.text('name', { max: 120 })
  const portal = input.text('portal', { max: 100 })
  insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'invalid_email')
  insist(await site(env), 'site_not_set_up', 409)
  insist(await one(env, `${privatePortal} AND id=?`, portal), 'private_portal_required', 409)
  const auth = operatorAuth(env), existing = await operatorByEmail(env, request, email)
  insist(!existing || existing.role !== 'owner', 'owner_access_fixed', 409)
  insist(!await one(env, 'SELECT 1 FROM gk_members WHERE email=? OR operator_id=?', email, existing?.id ?? null), 'already_has_access', 409)
  const previous = existing && await one(env, 'SELECT id, ended_at FROM gk_requester_access WHERE operator_id=?', existing.id)
  insist(!previous || previous.ended_at !== null, 'already_has_access', 409)
  const returnTo = `/request/${portal}`, sessionsAfter = now()
  const cancelled = previous && existing?.status === 'inactive' && await one(env, 'SELECT 1 FROM oa_invitation_cancellations WHERE operator_id=?', existing.id)
  let reactivatedVersion: number | undefined
  try {
    if (!existing || existing.status === 'invited' || cancelled) await auth.invite(request, { email, displayName: name, role: 'member', returnTo })
    else {
      insist(previous, 'already_has_access', 409)
      if (existing.status === 'inactive') reactivatedVersion = (await auth.setOperatorStatus(request, existing.id, 'active')).version
      const result = await auth.requestMagicLink(request, { email, returnTo })
      insist(!result.requiredProvider, 'provider_required', 409)
    }
    const operator = existing ?? await operatorByEmail(env, request, email)
    insist(operator, 'account_mismatch', 409)
    const id = previous?.id ?? newId(), authority = capabilitySql(actor.sessionId, 'site.manage')
    await commit(env, [guard(env, 'access_ended', authority.sql, ...authority.params),
      guard(env, 'private_portal_required', `EXISTS(${privatePortal} AND id=?)`, portal),
      guard(env, 'already_has_access', `EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND role='member' AND status!='inactive')
        AND NOT EXISTS(SELECT 1 FROM gk_members WHERE email=? OR operator_id=?)
        AND NOT EXISTS(SELECT 1 FROM gk_requester_access WHERE operator_id=? AND ended_at IS NULL)`, operator.id, email, operator.id, operator.id),
      stmt(env, `INSERT INTO gk_requester_access (id, operator_id, portal_id, name, sessions_after) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(operator_id) DO UPDATE SET portal_id=excluded.portal_id, name=excluded.name, ended_at=NULL, sessions_after=excluded.sessions_after`,
      id, operator.id, portal, name, sessionsAfter)],
      { actor: actor.id, action: 'access.requesterinvite', subject: id, detail: { portal } })
    return { id, portal }
  } catch (error) {
    // A failed resend must leave the revoked operator inactive. Preserve any
    // later native authority change or concurrently reopened requester grant.
    if (existing && reactivatedVersion !== undefined) await stmt(env, `UPDATE oa_operators SET status='inactive'
      WHERE id=? AND version=? AND role='member' AND status='active'
      AND EXISTS(SELECT 1 FROM gk_requester_access WHERE operator_id=? AND ended_at IS NOT NULL)`, existing.id, reactivatedVersion, existing.id).run()
    throw error
  }
}

export async function revokeRequester(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'site.manage')
  const id = input.text('requester', { max: 100 }), endedAt = now()
  const authority = capabilitySql(actor.sessionId, 'site.manage')
  await commit(env, [guard(env, 'access_ended', authority.sql, ...authority.params),
    guard(env, 'access_ended', 'EXISTS(SELECT 1 FROM gk_requester_access WHERE id=? AND ended_at IS NULL)', id),
    // Native status changes invalidate sessions and unconsumed links by version.
    // For pending invitations the Base cancellation ledger also preserves the need for fresh acceptance.
    stmt(env, "UPDATE oa_operators SET status='inactive' WHERE role='member' AND id=(SELECT operator_id FROM gk_requester_access WHERE id=?)", id),
    stmt(env, 'UPDATE gk_requester_access SET ended_at=?, sessions_after=? WHERE id=?', endedAt, endedAt, id)],
    { actor: actor.id, action: 'access.requesterrevoke', subject: id })
  return { id, status: 'ended' }
}

export async function setRole(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'site.manage')
  const member = await one(env, 'SELECT * FROM gk_members WHERE id = ?', input.text('member', { max: 100 }))
  insist(member, 'member_not_found', 404)
  insist(member.role !== 'owner', 'owner_access_fixed', 409)
  insist(member.status === 'active', 'access_ended', 409)
  const chosen = role(input)
  await commit(env, [stmt(env, 'UPDATE gk_members SET role = ? WHERE id = ?', chosen, member.id)], { actor: actor.id, action: 'access.role', subject: member.id, detail: { from: member.role, to: chosen } })
  return { id: member.id, role: chosen }
}

/** Ends access at once: the sign-in is deactivated and every session revoked. */
export async function endAccess(env: Bindings, actor: Actor, input: Input, request: Request) {
  requireCapability(actor, 'site.manage')
  const member = await one(env, 'SELECT * FROM gk_members WHERE id = ?', input.text('member', { max: 100 }))
  insist(member, 'member_not_found', 404)
  insist(member.role !== 'owner', 'owner_access_fixed', 409)
  insist(member.status === 'active', 'access_ended', 409)
  const auth = operatorAuth(env), operator = (await auth.listOperators(request)).find(operator => operator.id === member.operator_id)
  if (operator && operator.status !== 'inactive') {
    await auth.setOperatorStatus(request, operator.id, 'inactive')
    for (const session of await auth.listSessions(request, operator.id)) if (session.active) await auth.revokeSession(request, session.id)
  }
  await commit(env, [stmt(env, "UPDATE gk_members SET status = 'ended' WHERE id = ?", member.id)], { actor: actor.id, action: 'access.end', subject: member.id })
  return { id: member.id, status: 'ended' }
}
