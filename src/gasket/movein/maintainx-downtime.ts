import type { D1Database, D1Sql, Json } from '../../modules/import-kit/src/d1/index'

const sql = (query: string, ...params: unknown[]): D1Sql => ({ sql: query, params })
const FIELDS = ['asset_id', 'started_on', 'ended_on', 'minutes', 'reason', 'recorded_by', 'recorded_at', 'planned'] as const
const USED = '(SELECT COUNT(*) FROM gk_downtime_classes WHERE downtime_id=?)'

export const downtimeTarget = {
  async read(db: D1Database, id: string) {
    const row = await db.prepare(`SELECT *, ${USED} AS dependents FROM gk_downtime WHERE id=? AND maintainx_import_revision IS NOT NULL`).bind(id, id).first<any>()
    return row ? { revision: row.maintainx_import_revision, value: {
      ...Object.fromEntries(FIELDS.map(field => [field, row[field]])) as Record<string, Json>,
      ...(row.dependents ? { dependents: row.dependents } : {}),
    } } : undefined
  },
  matches(value: Record<string, any>, id: string, revision: string) {
    return sql(`EXISTS(SELECT 1 FROM gk_downtime WHERE id=? AND maintainx_import_revision=?
      AND ${FIELDS.map(field => `${field} IS ?`).join(' AND ')} AND ${USED}=0)`, id, revision, ...FIELDS.map(field => value[field]), id)
  },
  absent: (id: string) => sql('NOT EXISTS(SELECT 1 FROM gk_downtime WHERE id=?)', id),
  write: (value: Record<string, any>, id: string, revision: string) => [
    sql(`INSERT INTO gk_downtime(id,${FIELDS.join(',')},maintainx_import_revision) VALUES(?,${FIELDS.map(() => '?').join(',')},?)`,
      id, ...FIELDS.map(field => value[field]), revision),
  ],
  remove: (id: string) => [sql('DELETE FROM gk_downtime WHERE id=? AND maintainx_import_revision IS NOT NULL', id)],
  async ids(db: D1Database) {
    return (await db.prepare('SELECT id FROM gk_downtime WHERE maintainx_import_revision IS NOT NULL ORDER BY id').all<{ id: string }>()).results.map(row => row.id)
  },
  count: '(SELECT COUNT(*) FROM gk_downtime WHERE maintainx_import_revision IS NOT NULL)',
}
