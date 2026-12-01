import type { Bindings } from '../auth.server'
import { capabilitySql, humanMemberSql, humanSessionSql, type Actor } from './actor'
import { commit, guard, insist, one, stmt } from './core'
import type { Input } from './input'

export function purchaseDraftAuthoritySql(actor: Actor) {
  if (actor.role === 'owner') return capabilitySql(actor.sessionId, 'site.manage')
  const session = humanSessionSql(actor)
  return {
    sql: `${session.sql} AND EXISTS(SELECT 1 FROM gk_site_memberships
      WHERE site_id='primary' AND member_id=? AND purchase_draft=1)`,
    params: [...session.params, actor.id],
  }
}

export async function canDraftPurchase(env: Bindings, actor: Actor) {
  if (actor.service || actor.role === 'agent') return false
  if (actor.role === 'owner') return true
  const authority = purchaseDraftAuthoritySql(actor)
  return Boolean(await one(env, `SELECT 1 WHERE ${authority.sql}`, ...authority.params))
}

export async function setPurchaseDraftAccess(env: Bindings, actor: Actor, input: Input) {
  insist(actor.role === 'owner' && !actor.service, 'forbidden', 403)
  input.only(['member', 'allowed', 'revision', 'returnTo'])
  const member = input.text('member'), revision = input.integer('revision', { min: 0 })!
  const allowed = input.json('allowed')
  insist(typeof allowed === 'boolean', 'invalid_allowed')
  const staff = `EXISTS(SELECT 1 FROM gk_members m WHERE m.id=? AND m.role <> 'owner' AND ${humanMemberSql('m')})`
  insist(await one(env, `SELECT 1 WHERE ${staff}`, member), 'active_staff_required', 403)
  const owner = capabilitySql(actor.sessionId, 'site.manage')
  await commit(env, [
    guard(env, 'stale', owner.sql, ...owner.params),
    guard(env, 'stale', staff, member),
    guard(env, 'stale', `EXISTS(SELECT 1 FROM gk_site_memberships WHERE site_id='primary' AND member_id=?
      AND purchase_draft_revision=? AND purchase_draft<>?)`, member, revision, Number(allowed)),
    stmt(env, `UPDATE gk_site_memberships SET purchase_draft=?, purchase_draft_revision=purchase_draft_revision+1
      WHERE site_id='primary' AND member_id=?`, Number(allowed), member),
  ], { actor: actor.id, action: 'access.purchasedraft', subject: member, detail: { siteId: 'primary', allowed, revision: revision + 1 } })
  return { member, allowed, revision: revision + 1 }
}
