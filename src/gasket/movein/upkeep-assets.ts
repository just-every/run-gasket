import type { SourceRecord } from '../../modules/import-kit/src/d1/index'
import { insist } from '../core'
import { isDate } from '../dates'
import { holds, type Level } from '../hierarchy'
import { columns } from './csv'

export const UPKEEP_ASSETS = 'upkeep-assets'

export function upkeepColumns(header: string[]) {
  const read = columns(header)
  insist(read.has('Asset ID') && read.has('Name'), 'UpKeep Assets CSV requires Asset ID and Name columns')
  return read
}

/** Order parents before children while keeping the original row numbers and duplicate precedence. */
export function orderUpkeepAssets(records: SourceRecord[], header: string[]) {
  const read = upkeepColumns(header)
  const first = new Map<string, SourceRecord>()
  const get = (row: SourceRecord, key: string) => read.get(header.map(column => (row.payload as Record<string, string>)[column]), key)
  const children = new Map<SourceRecord, SourceRecord[]>()
  const ordered: SourceRecord[] = []
  const duplicates = new Map<number, number>()
  for (const row of records) {
    const id = get(row, 'Asset ID')
    if (!id) continue
    const previous = first.get(id)
    if (previous) duplicates.set(row.location.row!, previous.location.row!)
    else first.set(id, row)
  }
  for (const row of records) {
    const parent = duplicates.has(row.location.row!) ? undefined : first.get(get(row, 'Parent Asset ID'))
    if (!parent) ordered.push(row)
    else {
      const siblings = children.get(parent) ?? []
      siblings.push(row)
      children.set(parent, siblings)
    }
  }
  for (const row of ordered) for (const child of children.get(row) ?? []) ordered.push(child)
  const visited = new Set(ordered)
  const cycles = records.filter(row => !visited.has(row))
  return { records: [...ordered, ...cycles], duplicates, cycles: new Set(cycles.map(row => row.location.row)) }
}

function exportDate(get: (key: string) => string, column: string) {
  const value = get(column)
  if (!value) return null
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  const date = slash ? `${slash[3]}-${slash[1].padStart(2, '0')}-${slash[2].padStart(2, '0')}` : value
  insist(isDate(date), `${column} must be a valid UpKeep date (MM/DD/YYYY)`)
  return date
}

export function mapUpkeepAsset(get: (key: string) => string, today: string, parent: { id: string; level: Level } | undefined) {
  const sourceId = get('Asset ID')
  const tag = get('Barcode') || `UK-${sourceId}`
  const name = get('Name'), location = get('Location Name') || get('Location')
  const serial = get('Serial Number') || null, model = get('Model') || null, category = get('Category') || null
  const level: Level = parent ? 'component' : 'machine'
  insist(!get('Parent Asset ID') || (parent && holds(parent.level, level)), `UpKeep parent ${get('Parent Asset ID')} is missing or was rejected`)
  insist(name && name.length <= 160, 'Name is required and must be at most 160 characters')
  insist(location && location.length <= 160, 'Location Name is required and must be at most 160 characters')
  insist(tag.length <= 60, 'Barcode or generated tag must be at most 60 characters')
  insist((serial?.length ?? 0) <= 120 && (model?.length ?? 0) <= 120, 'Serial Number and Model must be at most 120 characters')
  insist((category?.length ?? 0) <= 80, 'Category must be at most 80 characters')
  const notes = [
    get('Description'),
    ...['Area', 'Additional Information', 'Manufacturer', 'Status'].flatMap(column => get(column) ? [`${column}: ${get(column)}`] : []),
  ].filter(Boolean).join('\n') || null
  insist((notes?.length ?? 0) <= 2000, 'Combined UpKeep notes must be at most 2000 characters')
  const purchasedOn = exportDate(get, 'Purchase Date'), commissionedOn = exportDate(get, 'Service Date')
  const warrantyUntil = exportDate(get, 'Warranty Expiration Date')
  insist(!purchasedOn || purchasedOn <= today, 'Purchase Date is in the future')
  insist(!commissionedOn || commissionedOn <= today, 'Service Date is in the future')
  insist(!purchasedOn || !commissionedOn || commissionedOn >= purchasedOn, 'Service Date is before Purchase Date')
  return {
    tag, name, location, serial, model, category, level, parent: parent?.id ?? null, notes,
    custodian: null, purchasedOn, commissionedOn, warrantyUntil,
  }
}

export const UPKEEP_GAPS = [
  'UpKeep asset CSV only. Work orders, schedules, meters, parts, attachments and access do not move in with this file.',
  'Gasket uses the barcode as the asset tag (or UK- plus Asset ID), with machines at the root and components under their exported parents. Include parent rows in the file.',
  'Status is kept in notes. Source assignments and financial values are kept in the private source record.',
]
