import { UPKEEP_ASSETS } from './upkeep-assets'
import { matchUpkeepAsset, readUpkeepAsset, removeUpkeepAsset, writeUpkeepAsset } from './upkeep-native'
import type { D1Database, D1Sql, Json } from '../../modules/import-kit/src/d1/index'
import { holds, LEVELS } from '../hierarchy'
import { NEXT_NUMBER } from '../core'
import { KINDS } from './target'
import { readExtra, extraMatch, extraWrite, extraAbsent, extraRemove } from './generic-extra-native'

export const sql = (query: string, ...params: unknown[]): D1Sql => ({ sql: query, params })
const OPEN = ['asset_id','location','title','description','kind','due_date','assignee_id','team_id','priority','estimate_minutes','status','created_by','created_at','version']
const openFields = (upkeep: boolean) => upkeep ? [...OPEN, 'waiting_status'] : OPEN
const ASSET_DETAILS = ['model', 'level', 'parent_id']
// Children from the same import are removed first by the journal. A later
// imported or native child is a dependency even if the parent was untouched.
const OWNED_CHILDREN = `NOT EXISTS(
  SELECT 1 FROM gk_assets child WHERE child.parent_id=? AND NOT EXISTS(
    SELECT 1 FROM ik_provenance p JOIN ik_provenance c ON c.job_id=p.job_id
    WHERE p.target_kind='assets' AND p.target_id=child.parent_id AND p.reversed=0
      AND c.target_kind='assets' AND c.target_id=child.id AND c.reversed=0))`

export const nativeKind = (kind: string) => kind === 'assets' || kind === UPKEEP_ASSETS ? 'asset' : kind === 'parts' ? 'part' : 'work'

export async function readNative(db: D1Database, kind: string, id: string, mappingVersion: string): Promise<{ native: Record<string, Json>; changed: boolean } | undefined> {
  if (kind === UPKEEP_ASSETS) return readUpkeepAsset(db, id)
  if(kind==='locations'||kind==='pms')return readExtra(db,kind,id,mappingVersion === 'upkeep-3')
  if (kind === 'open') {
    const row = await db.prepare('SELECT * FROM gk_work_orders WHERE id=?').bind(id).first<any>()
    if (!row) return
    const dependencies = await db.prepare(`SELECT (SELECT COUNT(*) FROM gk_audit WHERE subject=?)+(SELECT COUNT(*) FROM gk_comments WHERE work_order_id=?) AS n`).bind(id,id).first<any>()
    return { native: Object.fromEntries(openFields(mappingVersion === 'upkeep-2' || mappingVersion === 'upkeep-3').map(key => [key,row[key]])), changed: row.version !== 1 || dependencies!.n > 0 }
  }
  const row = await KINDS[nativeKind(kind)].read(db,id)
  if (!row) return
  const { customValues: _custom, dependents, ...native } = row.value
  if (kind === 'assets' && mappingVersion === 'upkeep-3') {
    const details = await db.prepare(`SELECT ${ASSET_DETAILS.join(',')}, (${OWNED_CHILDREN}) AS clean FROM gk_assets WHERE id=?`).bind(id,id).first<Record<string, Json>>()
    if (!details) return
    const { clean, ...extra } = details
    return { native: { ...native, ...extra }, changed: Boolean(dependents) || clean !== 1 }
  }
  if (kind === 'history') {
    const extra = (await db.prepare('SELECT source_system,details_json FROM gk_work_history WHERE id=?').bind(id).first<any>())!
    native.sourceSystem = extra.source_system; native.details = JSON.parse(extra.details_json)
  }
  if (kind === 'parts') native.category = (await db.prepare('SELECT category FROM gk_parts WHERE id=?').bind(id).first<any>())!.category
  return { native, changed: Boolean(dependents) }
}
export function nativeMatch(kind: string, id: string, value: Record<string, any>, revision: string, mappingVersion: string): D1Sql {
  if (kind === UPKEEP_ASSETS) return matchUpkeepAsset(id, value, revision)
  if(kind==='locations'||kind==='pms')return extraMatch(kind,id,value,mappingVersion === 'upkeep-3')
  if (kind !== 'open') {
    const match = KINDS[nativeKind(kind)].matches(value,id,revision)
    if (kind === 'assets' && mappingVersion === 'upkeep-3') {
      return sql(`(${match.sql}) AND EXISTS(SELECT 1 FROM gk_assets WHERE id=? AND ${ASSET_DETAILS.map(field => `${field} IS ?`).join(' AND ')}) AND (${OWNED_CHILDREN})`,
        ...match.params??[],id,...ASSET_DETAILS.map(field => value[field]??null),id)
    }
    if (kind === 'history') return sql(`(${match.sql}) AND EXISTS(SELECT 1 FROM gk_work_history WHERE id=? AND source_system IS ? AND details_json IS ?)`,...match.params??[],id,value.sourceSystem,JSON.stringify(value.details))
    if (kind === 'parts') return sql(`(${match.sql}) AND EXISTS(SELECT 1 FROM gk_parts WHERE id=? AND category IS ?)`,...match.params??[],id,value.category)
    return match
  }
  const fields = openFields(mappingVersion === 'upkeep-2' || mappingVersion === 'upkeep-3')
  return sql(`EXISTS(SELECT 1 FROM gk_work_orders WHERE id=? AND ${fields.map(key=>`${key} IS ?`).join(' AND ')})`,id,...fields.map(key=>value[key]??null))
}
export function nativeWrite(kind: string, id: string, value: Record<string, any>, revision: string, provider: 'spreadsheet' | 'upkeep', mappingVersion: string, importer: string): D1Sql[] {
  if (kind === UPKEEP_ASSETS) return writeUpkeepAsset(id, value, revision, importer)
  if(kind==='locations'||kind==='pms')return extraWrite(kind,id,value,mappingVersion === 'upkeep-3')
  if (kind === 'open') {
    const fields = openFields(mappingVersion === 'upkeep-2' || mappingVersion === 'upkeep-3')
    return [
      sql("INSERT INTO gk_guard(code,ok) SELECT 'asset_changed',? IS NULL OR EXISTS(SELECT 1 FROM gk_assets WHERE id=? AND retired_at IS NULL)",value.asset_id,value.asset_id),
      ...(value.waiting_status ? [sql(`INSERT INTO gk_guard(code,ok) SELECT 'waiting_status_changed',EXISTS(
        SELECT 1 FROM gk_work_statuses WHERE id=? AND retired_at IS NULL)`,value.waiting_status)] : []),
      sql(`INSERT INTO gk_work_orders(id,number,${fields.join(',')},created_via) VALUES(?,${NEXT_NUMBER},${fields.map(()=>'?').join(',')},?)`,id,...fields.map(key=>value[key]??null),provider),
    ]
  }
  if(kind==='history')return [sql("INSERT INTO gk_guard(code,ok) SELECT 'asset_changed',EXISTS(SELECT 1 FROM gk_assets WHERE id=? AND retired_at IS NULL)",value.asset),...KINDS.work.write(value,id,revision)]
  const writes = KINDS[nativeKind(kind)].write(value,id,revision,'spreadsheet')
  if (kind === 'assets' && mappingVersion === 'upkeep-3') {
    const allowed = LEVELS.filter(level => holds(level, value.level))
    if (value.parent_id) writes.push(sql(`INSERT INTO gk_guard(code,ok) SELECT 'parent_changed',
      EXISTS(SELECT 1 FROM gk_assets WHERE id=? AND id<>? AND retired_at IS NULL AND level IN (SELECT value FROM json_each(?)))`,
      value.parent_id,id,JSON.stringify(allowed)))
    writes.push(sql(`UPDATE gk_assets SET ${ASSET_DETAILS.map(field => `${field}=?`).join(',')} WHERE id=?`,...ASSET_DETAILS.map(field => value[field]??null),id))
  }
  return writes
}
export function nativeAbsent(kind: string, id: string): D1Sql {
  if(kind==='locations'||kind==='pms')return extraAbsent(kind,id)
  return kind === 'open' ? sql('NOT EXISTS(SELECT 1 FROM gk_work_orders WHERE id=?)',id) : KINDS[nativeKind(kind)].absent(id)
}
export function nativeRemove(kind: string, id: string, mappingVersion: string): D1Sql[] {
  if (kind === UPKEEP_ASSETS) return removeUpkeepAsset(id)
  if(kind==='locations'||kind==='pms')return extraRemove(kind,id)
  if (kind === 'assets' && mappingVersion === 'upkeep-3') return [
    sql("INSERT INTO gk_guard(code,ok) SELECT 'asset_has_children',NOT EXISTS(SELECT 1 FROM gk_assets WHERE parent_id=?)",id),
    ...KINDS.asset.remove(id),
  ]
  return kind === 'open' ? [sql('DELETE FROM gk_work_field_values WHERE work_order_id=?',id),sql('DELETE FROM gk_work_orders WHERE id=? AND version=1',id)] : KINDS[nativeKind(kind)].remove(id)
}
