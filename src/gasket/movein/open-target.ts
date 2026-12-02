import type { D1Database, D1Sql, Json } from '../../modules/import-kit/src/d1/index'
import { NEXT_NUMBER } from '../core'
import { humanMemberSql } from '../actor'

const sql = (query: string, ...params: unknown[]): D1Sql => ({ sql: query, params })
const FIELDS = ['asset_id', 'location', 'title', 'description', 'kind', 'due_date', 'assignee_id', 'team_id', 'priority', 'estimate_minutes', 'status', 'created_by', 'created_at', 'version']
const dependencies = '(SELECT COUNT(*) FROM gk_audit WHERE subject=?) + (SELECT COUNT(*) FROM gk_comments WHERE work_order_id=?)'

export async function readOpen(db: D1Database, id: string) {
  const row = await db.prepare('SELECT * FROM gk_work_orders WHERE id=?').bind(id).first<any>()
  if (!row) return
  const used = await db.prepare(`SELECT (${dependencies}) AS n`).bind(id, id).first<{ n: number }>()
  return { native: Object.fromEntries(FIELDS.map(field => [field, row[field]])) as Record<string, Json>, changed: row.version !== 1 || used!.n > 0, revision: row.maintainx_import_revision as string | null }
}

export function openMatch(id: string, value: Record<string, any>, revision?: string) {
  const guard = revision === undefined ? '' : ` AND maintainx_import_revision=? AND (${dependencies})=0`
  return sql(`EXISTS(SELECT 1 FROM gk_work_orders WHERE id=? AND ${FIELDS.map(field => `${field} IS ?`).join(' AND ')}${guard})`,
    id, ...FIELDS.map(field => value[field] ?? null), ...(revision === undefined ? [] : [revision, id, id]))
}

export function writeOpen(id: string, value: Record<string, any>, revision?: string) {
  return [
    sql("INSERT INTO gk_guard(code,ok) SELECT 'asset_changed',? IS NULL OR EXISTS(SELECT 1 FROM gk_assets WHERE id=? AND retired_at IS NULL)", value.asset_id, value.asset_id),
    ...(revision === undefined ? [] : [sql(`INSERT INTO gk_guard(code,ok) SELECT 'assignee_changed',? IS NULL OR EXISTS(
      SELECT 1 FROM gk_members m WHERE m.id=? AND m.role IN ('owner','lead','maintainer') AND ${humanMemberSql('m')})`, value.assignee_id, value.assignee_id)]),
    sql(`INSERT INTO gk_work_orders(id,number,${FIELDS.join(',')},created_via,maintainx_import_revision) VALUES(?,${NEXT_NUMBER},${FIELDS.map(() => '?').join(',')},?,?)`,
      id, ...FIELDS.map(field => value[field] ?? null), revision === undefined ? 'spreadsheet' : 'maintainx', revision ?? null),
  ]
}

export const openAbsent = (id: string) => sql('NOT EXISTS(SELECT 1 FROM gk_work_orders WHERE id=?)', id)
export const removeOpen = (id: string) => [sql('DELETE FROM gk_work_field_values WHERE work_order_id=?', id), sql('DELETE FROM gk_work_orders WHERE id=? AND version=1', id)]

export const openTarget = {
  async read(db: D1Database, id: string) {
    const row = await readOpen(db, id)
    if (row?.revision) return { value: { ...row.native, ...(row.changed ? { dependents: 1 } : {}) }, revision: row.revision }
  },
  matches: (value: Record<string, any>, id: string, revision: string) => openMatch(id, value, revision),
  absent: openAbsent,
  write: (value: Record<string, any>, id: string, revision: string) => writeOpen(id, value, revision),
  remove: removeOpen,
  async ids(db: D1Database) {
    return (await db.prepare('SELECT id FROM gk_work_orders WHERE maintainx_import_revision IS NOT NULL ORDER BY id').all<{ id: string }>()).results.map(row => row.id)
  },
  count: '(SELECT COUNT(*) FROM gk_work_orders WHERE maintainx_import_revision IS NOT NULL)',
}
