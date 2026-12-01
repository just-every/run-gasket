import { serviceActor } from './service-auth'
// The signed-in person as Gasket sees them: a Base operator-auth session joined
// to a Gasket member and that member's one role. Every handler asks for a
// capability here; the owner holds every role.
import { operatorAuth, type Bindings } from '../auth.server'
import { GasketError, insist, newId, now, one, stmt } from './core'
import { today } from './dates'

export const ROLES = ['lead', 'maintainer', 'supervisor', 'agent'] as const
export type Role = 'owner' | 'requester' | typeof ROLES[number]

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  lead: 'Maintenance lead',
  maintainer: 'Maintainer',
  supervisor: 'Supervisor',
  agent: 'Agent',
  requester: 'Request only',
}

export type Capability =
  | 'site.manage' | 'register.manage' | 'work.create' | 'work.assign' | 'work.do' | 'work.review'
  | 'board.read' | 'history.export' | 'audit.read' | 'proposal.prepare' | 'proposal.decide' | 'import.run' | 'comment.write' | 'agent.run'

const GRANTS: Record<Role, Capability[]> = {
  owner: ['site.manage', 'register.manage', 'work.create', 'work.assign', 'work.do', 'work.review', 'board.read', 'history.export', 'audit.read', 'proposal.prepare', 'proposal.decide', 'import.run', 'comment.write', 'agent.run'],
  lead: ['register.manage', 'work.create', 'work.assign', 'work.do', 'board.read', 'history.export', 'proposal.prepare', 'proposal.decide', 'import.run', 'comment.write'],
  // FIELD-009 (slice): technicians create corrective and emergency work for themselves (ADMIN-003's default right).
  maintainer: ['work.create', 'work.do', 'comment.write'],
  supervisor: ['work.review', 'board.read', 'history.export', 'audit.read', 'comment.write'],
  agent: ['proposal.prepare'],
  requester: [],
}

export interface Actor {
  id: string
  sessionId: string
  service?: { id: string; scopes: string[] }
  requesterPortal?: string
  email: string
  name: string
  role: Role
  zone: string
  today: string
}

export const can = (actor: Actor, capability: Capability) => GRANTS[actor.role].includes(capability)

export function requireCapability(actor: Actor, capability: Capability) {
  insist(can(actor, capability), 'forbidden', 403)
}

export async function siteZone(env: Bindings): Promise<string> {
  return (await one<{ timezone: string }>(env, 'SELECT timezone FROM gk_site WHERE singleton = 1'))?.timezone ?? 'UTC'
}

export async function currentActor(env: Bindings, request: Request): Promise<Actor | null> {
  if (request.headers.has('authorization')) return serviceActor(env, request)
  const session = await operatorAuth(env).getSession(request)
  if (!session) return null
  const email = session.operator.email.toLowerCase()
  const owner = session.operator.role === 'owner'
  if (!owner) {
    const grant = await one(env, `SELECT g.*, p.state AS site_state FROM gk_requester_access g
      LEFT JOIN gk_sites p ON p.id='primary' WHERE g.operator_id=?`, session.operator.id)
    if (grant) {
      insist(grant.site_state === 'active' && grant.ended_at === null && session.createdAt > grant.sessions_after && session.operator.status === 'active', 'access_ended', 403)
      const zone = await siteZone(env)
      return { id: grant.id, sessionId: session.id, email, name: grant.name, role: 'requester', requesterPortal: grant.portal_id, zone, today: today(zone) }
    }
  }
  let member = await one<{ id: string; name: string; role: Role; status: string }>(env, 'SELECT id, name, role, status FROM gk_members WHERE operator_id = ?', session.operator.id)
  if (!member && owner) {
    await env.DB.batch([stmt(env, "INSERT INTO gk_members (id, operator_id, email, name, role, created_at) VALUES (?, ?, ?, ?, 'owner', ?) ON CONFLICT DO NOTHING", newId(), session.operator.id, email, session.operator.displayName || email, now())])
    member = await one(env, 'SELECT id, name, role, status FROM gk_members WHERE operator_id = ?', session.operator.id)
  }
  if (!member) throw new GasketError('not_a_member', 403)
  insist(member.status === 'active' && session.operator.status === 'active', 'access_ended', 403)
  insist(owner || member.role !== 'owner', 'forbidden', 403)
  const zone = await siteZone(env)
  return { id: member.id, sessionId: session.id, email, name: member.name, role: owner ? 'owner' : member.role, zone, today: today(zone) }
}

/** Recheck a requester's live portal grant in the submission transaction. */
export function requesterSessionSql(actor: Actor) {
  return {
    sql: `EXISTS(SELECT 1 FROM gk_requester_access g JOIN oa_sessions s ON s.operator_id=g.operator_id
      JOIN oa_operators o ON o.id=g.operator_id JOIN gk_sites p ON p.id='primary'
      WHERE g.id=? AND g.portal_id=? AND g.ended_at IS NULL AND p.state='active' AND o.role='member' AND o.status='active'
      AND s.id=? AND s.created_at>g.sessions_after AND s.revoked_at IS NULL AND s.expires_at>? AND s.operator_version=o.version)`,
    params: [actor.id, actor.requesterPortal, actor.sessionId, Date.now()],
  }
}

/**
 * The same admission as SQL, for the import kit's in-batch authority checks:
 * the session is live, its operator active, and the member active with a role
 * that holds the capability.
 */
export function capabilitySql(sessionId: string, capability: Capability) {
  const roles = (Object.keys(GRANTS) as Role[]).filter(role => role !== 'owner' && GRANTS[role].includes(capability))
  return {
    sql: `EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id = s.operator_id WHERE s.id = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND o.version = s.operator_version AND o.status = 'active'
      AND EXISTS(SELECT 1 FROM gk_members m WHERE m.operator_id = o.id AND m.status = 'active' AND (o.role = 'owner' OR EXISTS(SELECT 1 FROM gk_site_memberships sm WHERE sm.member_id=m.id AND sm.site_id='primary' AND sm.status='active')) AND (o.role = 'owner' OR m.role IN (${roles.map(() => '?').join(', ') || "''"}))))`,
    // Session expiry uses the Worker's clock, including inside a dated job.
    params: [sessionId, Date.now(), ...roles],
  }
}

/** Internal messaging never borrows a service principal or an owner's bypass. */
export const HUMAN_ROLES: Role[] = ['owner', 'lead', 'maintainer', 'supervisor']
export function humanMemberSql(alias: string) {
  return `${alias}.status='active' AND EXISTS(SELECT 1 FROM oa_operators ho WHERE ho.id=${alias}.operator_id AND ho.status='active'
    AND (ho.role='owner' OR (ho.role!='owner' AND ${alias}.role IN ('lead','maintainer','supervisor'))))
    AND EXISTS(SELECT 1 FROM gk_site_memberships hs JOIN gk_sites hp ON hp.id=hs.site_id
      WHERE hs.member_id=${alias}.id AND hs.site_id='primary' AND hs.status='active' AND hp.state='active')`
}
export function humanSessionSql(actor: Actor) {
  return {
    sql: `EXISTS(SELECT 1 FROM gk_members hm JOIN oa_sessions hsession ON hsession.operator_id=hm.operator_id
      JOIN oa_operators hop ON hop.id=hm.operator_id WHERE hm.id=? AND hsession.id=? AND hsession.revoked_at IS NULL
      AND hsession.expires_at>? AND hsession.operator_version=hop.version AND ${humanMemberSql('hm')})`,
    params: [actor.id, actor.sessionId, Date.now()],
  }
}
