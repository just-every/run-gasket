import type { D1Database, D1Sql, Json } from '../../modules/import-kit/src/d1/index'
import { now } from '../core'
import { KINDS } from './target'
import { UPKEEP_ASSETS } from './upkeep-assets'

const sql = (query: string, ...params: unknown[]): D1Sql => ({ sql: query, params })
const lifecycleFields = ['purchasedOn', 'commissionedOn', 'warrantyUntil'] as const

// Same-job children are removed first. Treat other asset references as
// dependencies so undo reports a conflict before trying to delete the asset.
const assetReferences = [
  'gk_asset_contacts', 'gk_asset_states', 'gk_bom_revisions', 'gk_comments', 'gk_connector_subscriptions',
  'gk_documents', 'gk_findings', 'gk_loss_rates', 'gk_meters', 'gk_notices', 'gk_readings', 'gk_requisitions',
  'gk_request_targets', 'gk_requests', 'gk_route_stops', 'gk_service_agreements',
]
const unchangedDependencies = `
  NOT EXISTS (SELECT 1 FROM gk_assets child WHERE child.parent_id = a.id AND NOT EXISTS (
    SELECT 1 FROM ik_provenance child_import JOIN ik_provenance parent_import ON parent_import.job_id = child_import.job_id
    WHERE child_import.target_kind = '${UPKEEP_ASSETS}' AND child_import.target_id = child.id AND child_import.reversed = 0
      AND parent_import.target_kind = '${UPKEEP_ASSETS}' AND parent_import.target_id = child.parent_id AND parent_import.reversed = 0
  )) AND ${assetReferences.map(table => `NOT EXISTS (SELECT 1 FROM ${table} WHERE asset_id = a.id)`).join(' AND ')}`

export async function readUpkeepAsset(db: D1Database, id: string) {
  const asset = await KINDS.asset.read(db, id)
  if (!asset) return
  const row = await db.prepare(`SELECT a.model, a.level, a.parent_id, l.purchased_on, l.commissioned_on, l.warranty_until, l.revision,
    (${unchangedDependencies}) AS independent
    FROM gk_assets a LEFT JOIN gk_asset_lifecycle l ON l.asset_id = a.id WHERE a.id = ?`).bind(id).first<Record<string, Json>>()
  if (!row) return
  const { customValues: _custom, dependents, ...native } = asset.value
  const hasDates = row.purchased_on !== null || row.commissioned_on !== null || row.warranty_until !== null
  return {
    native: { ...native, model: row.model, level: row.level, parent: row.parent_id,
      purchasedOn: row.purchased_on, commissionedOn: row.commissioned_on, warrantyUntil: row.warranty_until },
    changed: Boolean(dependents || !row.independent || row.revision !== (hasDates ? 1 : null)),
  }
}

export function matchUpkeepAsset(id: string, value: Record<string, Json>, revision: string) {
  const asset = KINDS.asset.matches(value, id, revision)
  const dates = lifecycleFields.map(key => value[key])
  const lifecycle = dates.some(date => date !== null)
    ? sql('EXISTS (SELECT 1 FROM gk_asset_lifecycle WHERE asset_id = ? AND revision = 1 AND purchased_on IS ? AND commissioned_on IS ? AND warranty_until IS ?)', id, ...dates)
    : sql('NOT EXISTS (SELECT 1 FROM gk_asset_lifecycle WHERE asset_id = ?)', id)
  return sql(`(${asset.sql}) AND EXISTS (SELECT 1 FROM gk_assets a WHERE id = ? AND model IS ? AND level IS ? AND parent_id IS ?
    AND (${unchangedDependencies})) AND (${lifecycle.sql})`,
    ...asset.params ?? [], id, value.model, value.level, value.parent, ...lifecycle.params ?? [])
}

export function writeUpkeepAsset(id: string, value: Record<string, Json>, revision: string, importer: string) {
  const writes = []
  if (value.parent) writes.push(sql(`INSERT INTO gk_guard(code,ok) SELECT 'upkeep_parent_changed', EXISTS (
    SELECT 1 FROM gk_assets a JOIN gk_spreadsheet_rows s ON s.id = a.id AND s.kind = ?
    WHERE a.id = ? AND a.retired_at IS NULL AND a.level IN ('machine','component'))`, UPKEEP_ASSETS, value.parent))
  writes.push(...KINDS.asset.write(value, id, revision))
  writes.push(sql('UPDATE gk_assets SET model = ?, level = ?, parent_id = ? WHERE id = ?', value.model, value.level, value.parent, id))
  const dates = lifecycleFields.map(key => value[key])
  if (dates.some(date => date !== null)) writes.push(sql('INSERT INTO gk_asset_lifecycle (asset_id, purchased_on, commissioned_on, warranty_until, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)', id, ...dates, importer, now()))
  return writes
}

export function removeUpkeepAsset(id: string) {
  return [
    sql('DELETE FROM gk_asset_lifecycle WHERE asset_id = ?', id),
    sql("DELETE FROM gk_custom_history WHERE entity_type='asset' AND entity_id=?", id),
    ...KINDS.asset.remove(id),
  ]
}
