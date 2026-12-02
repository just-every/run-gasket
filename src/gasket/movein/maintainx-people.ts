import type { Bindings } from '../../auth.server'
import { all, insist } from '../core'
import type { D1Database, D1Sql, Json } from '../../modules/import-kit/src/d1/index'

const sql = (query: string, ...params: unknown[]): D1Sql => ({ sql: query, params })
const operatorId = (id: string) => `maintainx:${id}`

export async function roster(env: Bindings) {
  return await all<{ id: string; email: string; name: string; role: string; operatorStatus: string; admitted: number }>(env, `
    SELECT m.id, lower(o.email) AS email, coalesce(m.name, o.display_name) AS name, m.role, o.status AS operatorStatus,
      CASE WHEN m.status='active' AND (o.role='owner' OR EXISTS(SELECT 1 FROM gk_site_memberships
        WHERE member_id=m.id AND site_id='primary' AND status='active')) THEN 1 ELSE 0 END AS admitted
    FROM oa_operators o LEFT JOIN gk_members m ON m.operator_id=o.id
    UNION ALL SELECT id,lower(email),name,role,'inactive',0 FROM gk_members WHERE operator_id IS NULL`)
}

export function apiPage(bytes: Uint8Array, key: 'users' | 'maintenancePlans'): Record<string, Json>[] {
  let page
  try { page = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { insist(false, 'invalid_maintainx_api_json') }
  if (key === 'users' && (Array.isArray(page) || page?.user)) {
    const details = Array.isArray(page) ? page : [page]
    insist(details.every(item => item?.user && typeof item.user === 'object' && !Array.isArray(item.user)), 'invalid_maintainx_user_details')
    return details.map(item => item.user)
  }
  insist(page && Array.isArray(page[key]) && page[key].every((user: unknown) => user && typeof user === 'object' && !Array.isArray(user)), 'invalid_maintainx_api_page')
  insist(page.nextCursor === null && page.nextPageUrl === null, 'maintainx_api_incomplete_page')
  return page[key]
}

export const sourceName = (user: Record<string, Json>) => [user.firstName, user.lastName].filter(part => typeof part === 'string').join(' ').trim()

export function person(user: Record<string, Json>) {
  const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : ''
  const name = sourceName(user)
  const dated = (date: Json) => typeof date === 'string' && Number.isFinite(Date.parse(date))
  if (user.removedFromOrganization === true || !dated(user.createdAt)) return { reason: 'no current organization membership evidenced by createdAt' }
  if (!dated(user.lastVisitedAt)) return { reason: 'no prior organization visit or accepted membership evidenced' }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return { reason: 'no usable email; phone-only identities require separate mapping' }
  if (!name || name.length > 120) return { reason: 'no usable display name' }
  if (user.authType !== 'NORMAL') return { reason: 'email sign-in is not evidenced; SSO identities need independent mapping' }
  return { email, name }
}

const MEMBERS = "SELECT m.*,o.status AS operator_status,o.version AS operator_version,o.display_name FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id WHERE m.id=? AND o.id=?"
const USED = `((SELECT COUNT(*) FROM gk_audit WHERE actor=m.id OR subject=m.id)
  + (SELECT COUNT(*) FROM oa_sessions WHERE operator_id=m.operator_id)
  + (SELECT COUNT(*) FROM oa_tokens WHERE operator_id=m.operator_id)
  + (SELECT COUNT(*) FROM oa_external_identities WHERE operator_id=m.operator_id)
  + (SELECT COUNT(*) FROM gk_site_memberships WHERE member_id=m.id AND (site_id<>'primary' OR revision<>1))
  + (SELECT COUNT(*) FROM gk_work_orders w WHERE (w.assignee_id=m.id OR w.created_by=m.id)
      AND NOT EXISTS(SELECT 1 FROM ik_provenance pw JOIN ik_provenance pm ON pm.job_id=pw.job_id
        WHERE pw.target_kind='open' AND pw.target_id=w.id AND pw.reversed=0
          AND pm.target_kind='member' AND pm.target_id=m.id AND pm.reversed=0)))`

export const memberTarget = {
  async read(db: D1Database, id: string) {
    const row = await db.prepare(MEMBERS.replace('m.*,', `m.*,${USED} AS dependents,`)).bind(id, operatorId(id)).first<any>()
    return row ? { revision: row.maintainx_import_revision, value: { email: row.email, name: row.name, role: row.role, createdAt: row.created_at,
      ...(row.status !== 'active' || row.operator_status !== 'active' || row.name !== row.display_name || row.dependents ? { dependents: Math.max(1, row.dependents) } : {}) } } : undefined
  },
  matches(value: Record<string, any>, id: string, revision: string) {
    // The import kit owns the revision. Operator version 1 remains the precondition for undo.
    return sql(`EXISTS(${MEMBERS} AND m.email IS ? AND m.name IS ? AND o.display_name IS ?
      AND m.role IS ? AND m.created_at IS ? AND o.status='active' AND m.status='active' AND o.version=1
      AND m.maintainx_import_revision=? AND ${USED}=0)`, id, operatorId(id), value.email, value.name, value.name, value.role, value.createdAt, revision)
  },
  absent: (id: string) => sql('NOT EXISTS(SELECT 1 FROM gk_members WHERE id=?) AND NOT EXISTS(SELECT 1 FROM oa_operators WHERE id=?)', id, operatorId(id)),
  write: (value: Record<string, any>, id: string, revision: string) => [
    sql("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES (?,?,?,'member','active',?)", operatorId(id), value.email, value.name, value.createdAt),
    sql("INSERT INTO gk_members(id,operator_id,email,name,role,status,created_at,maintainx_import_revision) VALUES (?,?,?,?,?,'active',?,?)", id, operatorId(id), value.email, value.name, value.role, value.createdAt, revision),
  ],
  remove: (id: string) => [
    sql('DELETE FROM gk_site_memberships WHERE member_id=?', id),
    sql('DELETE FROM gk_members WHERE id=? AND operator_id=?', id, operatorId(id)),
    sql('DELETE FROM oa_operators WHERE id=?', operatorId(id)),
  ],
  async ids(db: D1Database) {
    return (await db.prepare("SELECT id FROM gk_members WHERE operator_id='maintainx:'||id ORDER BY id").all<{ id: string }>()).results.map(row => row.id)
  },
  count: "(SELECT COUNT(*) FROM gk_members WHERE operator_id='maintainx:'||id)",
}
