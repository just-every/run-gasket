import type { D1TargetAdapter, Json } from '../../modules/import-kit/src/d1/index'
import { holds, LEVELS, type Level } from '../hierarchy'
import { gasketTargets } from './target'

export type FiixAssetRow = {
  row: number
  cells: string[]
  code: string
  parentCode: string
}

/** Parent-first application lets the import kit undo in the reverse order. */
export function orderFiixRows(rows: FiixAssetRow[], firstByCode: Map<string, number>) {
  const ready: FiixAssetRow[] = [], waiting = new Map<number, FiixAssetRow[]>()
  for (const row of rows) {
    const parent = firstByCode.get(row.parentCode)
    if (parent === undefined) ready.push(row)
    else {
      const children = waiting.get(parent) ?? []
      children.push(row)
      waiting.set(parent, children)
    }
  }
  for (const row of ready) {
    ready.push(...waiting.get(row.row) ?? [])
    waiting.delete(row.row)
  }
  const cyclic = [...waiting.values()].flat()
  return { ordered: [...ready, ...cyclic], cyclic: new Set(cyclic.map(row => row.row)) }
}

export function fiixTargets(importer: string): D1TargetAdapter {
  const targets = gasketTargets(importer)
  return {
    ...targets,
    async read(db, destination, kind, id) {
      const row = await targets.read(db, destination, kind, id)
      if (!row) return
      const placement = await db.prepare('SELECT parent_id, level FROM gk_assets WHERE id=?')
        .bind(id).first<{ parent_id: string | null; level: Level }>()
      if (!placement) return
      const { parent_id: parent, level } = placement
      if (parent || level !== 'machine') row.value = { ...(row.value as Record<string, Json>), parent, level }
      return row
    },
    matches(row, destination, kind, id) {
      const base = targets.matches(row, destination, kind, id)
      if (!row) return base
      const value = row.value as Record<string, Json>
      return {
        sql: `(${base.sql}) AND EXISTS(SELECT 1 FROM gk_assets WHERE id=? AND parent_id IS ? AND level=?)`,
        params: [...base.params ?? [], id, value.parent ?? null, value.level ?? 'machine'],
      }
    },
    write(row) {
      const { tag, parent, level } = row.value as Record<string, Json>
      const writes = [{
        sql: "INSERT INTO gk_guard(code,ok) SELECT 'asset_tag_taken', NOT EXISTS(SELECT 1 FROM gk_assets WHERE tag = ? COLLATE NOCASE)",
        params: [tag],
      }, ...targets.write(row)]
      if (parent) {
        const allowed = LEVELS.filter(candidate => holds(candidate, level as Level))
        writes.push({
          sql: `INSERT INTO gk_guard(code,ok) SELECT 'fiix_parent_changed', EXISTS(
            SELECT 1 FROM gk_assets WHERE id=? AND retired_at IS NULL AND level IN (SELECT value FROM json_each(?)))`,
          params: [parent, JSON.stringify(allowed)],
        })
      }
      if (level) writes.push({ sql: 'UPDATE gk_assets SET parent_id=?, level=? WHERE id=?', params: [parent, level, row.targetId] })
      return [...writes, { sql: 'DELETE FROM gk_guard' }]
    },
  }
}
