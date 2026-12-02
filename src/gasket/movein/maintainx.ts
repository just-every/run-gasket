// Move-in kit 1: MaintainX. Reads MaintainX's asset export, part export,
// manual meter-reading export and work-order export (MIG-002 history) (CSV, MaintainX's documented column names)
// through Base's import kit: a dry run that writes nothing, apply bound to the
// reviewed fingerprint, a durable journal with retained originals, re-import
// that adds nothing, and strict undo that removes only an untouched import.
import type { Bindings } from '../../auth.server'
import { applyD1ImportBatches, canonicalJson, createD1ImportJob, planD1Import, readD1ImportJob, resumeD1Import, sha256, undoD1Import, type D1ImportContext, type Json, type SourceBundle, type SourceRecord, type TargetEffect } from '../../modules/import-kit/src/d1/index'
import { sourceIdentity } from '../../modules/import-kit/src/provenance/identity'
import { capabilitySql, requireCapability, type Actor } from '../actor'
import { codeList, matchCode } from '../codes'
import { GasketError, all, commit, insist, one, now, stmt, sha256Hex } from '../core'
import { isDate, localNow, zonedInstant } from '../dates'
import type { Input } from '../input'
import { compareMeter, meterNumber, toMilli } from '../quantity'
import { columns, readCsv } from './csv'
import { WORK_NEEDS, cents, isOpenWork, mapOpenWork, mapWork } from './maintainx-work'
import { assetCustomMapping, type CustomMapping } from './maintainx-custom'
import { KINDS, gasketTargets } from './target'

import { apiPage, person, roster, sourceName } from './maintainx-people'

const namespace = 'maintainx', mappingVersion = 'maintainx-csv-1', destination = 'register'
const FILE_BYTES = 4_000_000
const CSV_FILES = ['assets', 'parts', 'readings', 'work', 'assetStatus'] as const
const FILES = [...CSV_FILES, 'users', 'plans'] as const
type FileName = typeof FILES[number]
const NEEDS: Record<typeof CSV_FILES[number], string[]> = {
  assets: ['ID', 'Name'],
  parts: ['ID', 'Name', 'Quantity'],
  readings: ['Meter ID', 'Meter Name', 'Asset Name', 'Unit of Measure (U/M)', 'Reading', 'Entered On'],
  work: WORK_NEEDS,
  assetStatus: ['ID', 'Asset ID', 'Status', 'Started At'],
}
const METER_FIELDS = ['Meter ID', 'Meter Name', 'Asset Name', 'Unit of Measure (U/M)']
const COUNTER_UNITS = /^(h|hr|hrs|hour|hours|km|kms|kilometres|kilometers|mi|mile|miles|cycle|cycles|count|counts|start|starts)$/i

export type DateOrder = 'MDY' | 'DMY'

/** MaintainX "Entered On": ISO, or month-first / day-first with optional time and AM/PM. */
export function parseEnteredOn(text: string, order: DateOrder, zone = 'UTC'): string | null {
  const value = text.trim()
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/)
  const pad = (n: number) => String(n).padStart(2, '0')
  const build = (y: number, m: number, d: number, h: number, min: number) => { const date = `${y}-${pad(m)}-${pad(d)}`; return isDate(date) && h < 24 && min < 60 ? `${date}T${pad(h)}:${pad(min)}` : null }
  if (iso) {
    const wall = build(+iso[1], +iso[2], +iso[3], +iso[4], +iso[5])
    if (!wall || !iso[6]) return wall
    const instant = Date.parse(wall + iso[6])
    return Number.isFinite(instant) ? localNow(zone, instant) : null
  }
  if (isDate(value)) return `${value}T00:00`
  const us = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?)?$/)
  if (!us) return null
  let hour = us[4] ? Number(us[4]) : 0
  if (us[6] && (hour < 1 || hour > 12)) return null
  if (us[6]) { if (hour === 12) hour = 0; if (/p/i.test(us[6])) hour += 12 }
  const [m, d] = order === 'MDY' ? [+us[1], +us[2]] : [+us[2], +us[1]]
  return build(+us[3], m, d, hour, us[5] ? Number(us[5]) : 0)
}

interface KitFile { filename: string; bytes: Uint8Array }

async function kitFile(input: Input, name: FileName, optional: boolean): Promise<KitFile | null> {
  if (input.has(`${name}_b64`)) {
    const base64 = input.text(`${name}_b64`, { max: 6_000_000 })
    insist(/^[A-Za-z0-9+/]*={0,2}$/.test(base64), 'invalid_base64')
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0))
    insist(bytes.length > 0 && bytes.length <= FILE_BYTES, 'file_size')
    return { filename: input.text(`${name}_name`, { max: 200 }), bytes }
  }
  return await input.file(name, { optional, maxBytes: FILE_BYTES })
}

const hex = (text: string) => sha256(text)
export const targetIds = {
  asset: (id: string) => hex(`gasket:maintainx:asset:${id}`),
  meter: (id: string) => hex(`gasket:maintainx:meter:${id}`),
  reading: (meter: string, row: string) => hex(`gasket:maintainx:reading:${meter}:${row}`),
  part: (id: string) => hex(`gasket:maintainx:part:${id}`),
  work: (id: string) => hex(`gasket:maintainx:work:${id}`),
  downtime: (id: string) => hex(`gasket:maintainx:downtime:${id}`),
  member: (id: string) => hex(`gasket:maintainx:member:${id}`),
}

export interface Preview {
  fingerprint: string
  counts: Json
  create: { assets: number; meters: number; readings: number; parts: number; work: number }
  /** Rows an earlier apply already moved in with the same values: applying again leaves them as they are. */
  unchanged: number
  rejected: { location: string; sourceId: string; entity: string; reason: string }[]
  attention: { location: string; sourceId: string; field?: string; reason: string }[]
  conflicts: { sourceId: string; location: string; reason: string }[]
  entities: Record<string, { input: number; create: number; unchanged: number; notCarried: number }>
  gaps: string[]
  carry: Record<string, string>
  customMapping: CustomMapping
}

/** Import authority is checked in SQL on every batch: a live session whose member may run imports. */
function importContext(actor: Actor, env: Bindings, includePeople = false): D1ImportContext {
  const capability = includePeople ? 'site.manage' : 'import.run'
  requireCapability(actor, capability)
  return { destination, namespace, mappingVersion, storage: { database: env.DB as never, targets: gasketTargets(actor.id) }, authorization: { principalId: includePeople ? 'role:site-manage' : 'role:import', predicate: () => capabilitySql(actor.sessionId, capability) }, batchSize: 25 }
}


/** Counter readings checked in date order, whatever order the export lists them in: each one
 * against the readings dated before and after it, from the file and already in Gasket.
 * Returns the reason each refused row (by row number) is refused. */
function counterOrder(table: { rows: { cells: string[]; row: number }[]; read: ReturnType<typeof columns> }, parse: (text: string) => string | null, today: string, native: { meter_id: string; value: string; takenOn: string }[]) {
  const definitions = new Map<string, string[]>()
  const refused = new Map<number, string>(), byMeter = new Map<string, { row: number; value: string; takenOn: string }[]>()
  for (const { cells, row } of table.rows) {
    const meterId = table.read.get(cells, 'Meter ID'), takenOn = parse(table.read.get(cells, 'Entered On'))
    const definition = METER_FIELDS.slice(1).map(key => table.read.get(cells, key))
    const first = definitions.get(meterId)
    if (first && first.some((value, i) => value !== definition[i])) {
      refused.set(row, 'meter name, asset or unit differs from the definition for this Meter ID')
      continue
    }
    if (!first) definitions.set(meterId, definition)
    if (!meterId || !takenOn || takenOn > today) continue
    let value: string
    try { value = meterNumber(table.read.get(cells, 'Reading')) } catch { continue }
    byMeter.set(meterId, [...(byMeter.get(meterId) ?? []), { row, value, takenOn }])
  }
  for (const [meterId, rows] of byMeter) {
    const first = table.rows.find(item => table.read.get(item.cells, 'Meter ID') === meterId)!
    if (!COUNTER_UNITS.test(table.read.get(first.cells, 'Unit of Measure (U/M)') || 'units')) continue
    const kept = native.filter(reading => reading.meter_id === targetIds.meter(meterId))
    const accepted: { value: string; takenOn: string }[] = []
    for (const reading of [...rows].sort((a, b) => a.takenOn.localeCompare(b.takenOn) || a.row - b.row)) {
      const earlier = [...kept, ...accepted].filter(other => other.takenOn <= reading.takenOn).reduce<{ value: string } | null>((max, other) => !max || compareMeter(other.value, max.value) > 0 ? other : max, null)
      const later = kept.filter(other => other.takenOn > reading.takenOn).reduce<{ value: string } | null>((min, other) => !min || compareMeter(other.value, min.value) < 0 ? other : min, null)
      if (earlier && compareMeter(reading.value, earlier.value) < 0) refused.set(reading.row, `counter reading ${reading.value} is lower than the earlier ${earlier.value}`)
      else if (later && compareMeter(reading.value, later.value) > 0) refused.set(reading.row, `counter reading ${reading.value} is higher than the later ${later.value} recorded in Gasket`)
      else accepted.push(reading)
    }
  }
  return refused
}

async function build(env: Bindings, actor: Actor, input: Input) {
  const uploadFields = FILES.flatMap(name => [name, name + '_b64', name + '_name'])
  input.only([...uploadFields, 'dateFormat', 'fingerprint', 'returnTo', 'sourceCurrency', 'customMapping', 'customColumn', 'customField'])
  const supplied = new Set<string>()
  for (const [key] of input.entries()) {
    if (!uploadFields.includes(key)) continue
    insist(!supplied.has(key), 'duplicate_' + key)
    supplied.add(key)
  }
  for (const name of FILES) {
    insist(!(input.has(name) && input.has(name + '_b64')), 'duplicate_' + name)
    insist(input.has(name + '_name') === input.has(name + '_b64'), 'incomplete_' + name)
  }
  const order = (input.text('dateFormat', { optional: true, max: 3 }) || 'MDY') as DateOrder
  insist(order === 'MDY' || order === 'DMY', 'invalid_dateFormat')
  const sourceCurrency = input.text('sourceCurrency', { optional: true, max: 3 }).toUpperCase()
  insist(!sourceCurrency || /^[A-Z]{3}$/.test(sourceCurrency), 'invalid_sourceCurrency')
  const files: Partial<Record<FileName, KitFile>> = {}
  for (const name of FILES) { const file = await kitFile(input, name, name !== 'assets'); if (file) files[name] = file }
  const context = importContext(actor, env, !!files.users)
  const parse = (text: string) => parseEnteredOn(text, order, actor.zone)
  function instant(text: string) {
    const local = parse(text)
    if (!local) return null
    const offset = text.match(/(Z|[+-]\d{2}:?\d{2})$/)?.[1]
    const seconds = text.trim().match(/\d{1,2}:\d{2}:(\d{2})(?:\.(\d+))?/)
    if (seconds && Number(seconds[1]) > 59) return null
    const subMinute = seconds ? Number(seconds[1]) * 1000 + Number((seconds[2] ?? '').padEnd(3, '0').slice(0, 3)) : 0
    const value = offset ? Date.parse(text.replace(' ', 'T').replace(/T(\d):/, 'T0$1:')) : zonedInstant(actor.zone, local) + subMinute
    return Number.isFinite(value) ? value : null
  }
  const carry: Record<string, string> = { dateFormat: order, sourceCurrency }
  const artifacts: SourceBundle['artifacts'] = [], records: SourceRecord[] = []
  const tables: Partial<Record<typeof CSV_FILES[number], { header: string[]; rows: { cells: string[]; row: number }[]; read: ReturnType<typeof columns>; hash: string; filename: string }>> = {}
  const prior = new Map((await all<{ identity: string; source_hash: string; effects_hash: string; source_row: number | null }>(env,
    `SELECT s.identity,s.source_hash,s.effects_hash,json_extract(p.record_json,'$.location.row') AS source_row
     FROM ik_sources s JOIN ik_jobs j ON j.id=s.job_id LEFT JOIN ik_provenance p ON p.source_identity=s.identity AND p.job_id=s.job_id AND p.reversed=0
     WHERE j.destination=? AND j.namespace=?`,
    destination, namespace)).map(row => [row.identity, row]))
  const record = (kind: string, sourceId: string, payload: Json, file: { hash: string; filename: string }, row: number) =>
    records.push({ namespace, kind, sourceId, payload, payloadHash: sha256(canonicalJson(payload)), artifactHash: file.hash, location: { artifact: file.filename, row } })
  function jsonRecords(kind: string, rows: Record<string, Json>[], file: { hash: string; filename: string }) {
    const seen = new Set<string>()
    for (const [index, payload] of rows.entries()) {
      const id = Number.isSafeInteger(payload.id) && Number(payload.id) > 0 ? String(payload.id) : ''
      const duplicate = seen.has(id)
      if (id) seen.add(id)
      record(kind, `${kind}:${id || 'no-id'}${!id || duplicate ? `:row-${index + 1}` : ''}`, { id, duplicate, fields: payload }, file, index + 1)
    }
  }
  for (const name of ['users', ...CSV_FILES, 'plans'] as const) {
    const file = files[name]
    if (!file) continue
    const base64 = btoa(Array.from(file.bytes, byte => String.fromCharCode(byte)).join(''))
    const hash = await sha256Hex(file.bytes)
    artifacts.push({ name: file.filename, sha256: hash, size: file.bytes.length, original: { status: 'available', base64 } })
    carry[`${name}_b64`] = base64; carry[`${name}_name`] = file.filename
    if (name === 'users' || name === 'plans') {
      jsonRecords(name === 'users' ? 'member' : 'plan', apiPage(file.bytes, name === 'users' ? 'users' : 'maintenancePlans'), { filename: file.filename, hash })
      continue
    }
    const sheet = readCsv(file.bytes, file.filename)
    insist(sheet.rows.length >= 1, `${name}_empty`)
    const read = columns(sheet.rows[0])
    insist(read.unique, name + '_duplicate_columns')
    insist(sheet.rows.slice(1).every(row => row.length <= sheet.rows[0].length), name + '_extra_cells')
    const missing = NEEDS[name].filter(column => !read.has(column))
    if (missing.length) throw new GasketError(`${name}_columns`, 400, { needs: NEEDS[name], missing })
    tables[name] = { header: sheet.rows[0], rows: sheet.rows.slice(1).map((cells, index) => ({ cells, row: index + 2 })), read, hash, filename: file.filename }
  }
  const custom = await assetCustomMapping(env, input, tables.assets!.header)
  carry.customMapping = custom.carry
  const cellsOf = (table: NonNullable<(typeof tables)[typeof CSV_FILES[number]]>, cells: string[]) => Object.fromEntries(table.header.map((header, index) => [header || `column ${index + 1}`, cells[index] ?? '']))
  type CsvTable = NonNullable<typeof tables.assets>
  function csvRecord(kind: string, id: string, table: CsvTable, cells: string[], row: number, extra?: { duplicate: boolean }) {
    const allCells = cellsOf(table, cells)
    // Existing journals from the original CSV adapter include the row number in the payload hash.
    const previous = prior.get(sourceIdentity(destination, namespace, kind, id))
    const legacy = { row: previous?.source_row ?? row, ...extra, cells: allCells }
    const payload = previous?.source_hash === sha256(canonicalJson(legacy)) ? legacy
      : { ...extra, cells: kind === 'meter' ? Object.fromEntries(METER_FIELDS.map(key => [key, table.read.get(cells, key)])) : allCells }
    record(kind, id, payload, table, row)
  }
  // Source identity follows MaintainX's ID, so a later export of the same record is recognised.
  // A repeated ID (or a row without one) gets its own identity and is rejected in mapping.
  for (const [name, kind] of [['assets', 'asset'], ['parts', 'part']] as const) {
    const table = tables[name], seen = new Set<string>()
    if (table) for (const row of table.rows) {
      const id = table.read.get(row.cells, 'ID')
      const sourceId = id && !seen.has(id) ? `${kind}:${id}` : `${kind}:${id || 'no-id'}:row-${row.row}`
      if (id) seen.add(id)
      csvRecord(kind, sourceId, table, row.cells, row.row)
    }
  }
  const submittedReadings = new Set<string>()
  const readings = tables.readings
  const priorReadings = readings ? await all<{ id: string; meter_id: string; value: string; takenOn: string; sourceId: string | null }>(env,
    `SELECT r.id,r.meter_id,r.value,r.taken_on AS takenOn,json_extract(p.record_json,'$.sourceId') AS sourceId
     FROM gk_readings r LEFT JOIN ik_provenance p ON p.destination=? AND p.target_kind='reading' AND p.target_id=r.id AND p.reversed=0
     ORDER BY r.taken_on,r.id`, destination) : []
  if (readings) {
    const meters = new Map<string, number>()
    for (const row of readings.rows) { const id = readings.read.get(row.cells, 'Meter ID'); if (id && !meters.has(id)) meters.set(id, row.row) }
    for (const [id, row] of meters) csvRecord('meter', `meter:${id}`, readings, readings.rows.find(item => item.row === row)!.cells, row)
    // The export has no reading ID. Use meter and source instant, distinguishing multiple readings at that instant.
    const occurrences = new Map<string, number>()
    const occurrenceId = (key: string) => {
      const count = (occurrences.get(key) ?? 0) + 1
      occurrences.set(key, count)
      return count === 1 ? key : `${key}:${count}`
    }
    const legacyByMinute = new Map<string, string[]>()
    for (const prior of priorReadings) {
      if (!prior.sourceId || !/:[0-9a-f]{24}(?::\d+)?$/.test(prior.sourceId)) continue
      const key = prior.meter_id + ':' + prior.takenOn
      const ids = legacyByMinute.get(key) ?? []
      ids.push(prior.sourceId)
      legacyByMinute.set(key, ids)
    }
    for (const row of readings.rows) {
      const meter = readings.read.get(row.cells, 'Meter ID'), entered = readings.read.get(row.cells, 'Entered On')
      const stableId = occurrenceId(`reading:${meter}:at-${instant(entered) ?? sha256(entered)}`)
      const oldId = occurrenceId(`reading:${meter}:${sha256(row.cells.join('\u001f')).slice(0, 24)}`)
      const known = (id: string) => prior.has(sourceIdentity(destination, namespace, 'reading', id))
      const candidates = legacyByMinute.get(targetIds.meter(meter) + ':' + parse(entered))
      const legacy = candidates?.find(id => !submittedReadings.has(targetIds.reading(meter, id)))
      // Earlier adapters hashed the selected columns in their exported order. Reuse the journal identity
      // or surface a source-content conflict if the old and new observations cannot be reconciled.
      const sourceId = known(stableId) ? stableId : known(oldId) ? oldId : legacy ?? stableId
      submittedReadings.add(targetIds.reading(meter, sourceId))
      csvRecord('reading', sourceId, readings, row.cells, row.row)
    }
  }
  // Work history last, so an undo removes it before the assets it names.
  const work = tables.work, workSeen = new Set<string>()
  if (work) for (const row of work.rows) {
    const id = work.read.get(row.cells, 'ID')
    csvRecord('work', id && !workSeen.has(id) ? `work:${id}` : `work:${id || 'no-id'}:row-${row.row}`, work, row.cells, row.row)
    if (id) workSeen.add(id)
  }

  const assetStatus = tables.assetStatus
  const statusRows = new Set<string>()
  if (assetStatus) for (const row of assetStatus.rows) {
    const id = assetStatus.read.get(row.cells, 'ID')
    const duplicate = statusRows.has(id)
    if (id) statusRows.add(id)
    csvRecord('assetStatus', `assetStatus:${id || 'no-id'}${!id || duplicate ? `:row-${row.row}` : ''}`,
      assetStatus, row.cells, row.row, { duplicate })
  }

  // What Gasket already holds, so duplicates are refused rather than merged.
  const occupiedTags = new Map((await all<{ id: string; tag: string }>(env, 'SELECT id, tag FROM gk_assets')).map(row => [row.tag.toLowerCase(), row.id]))
  const occupiedNumbers = new Map((await all<{ id: string; number: string }>(env, 'SELECT id, number FROM gk_parts')).map(row => [row.number.toLowerCase(), row.id]))
  const people = await roster(env)
  const byEmail = new Map(people.map(person => [person.email, person]))
  const assignable = new Map<string, Set<string>>()
  const addAssignee = (name: string, id: string) => {
    const key = name.toLowerCase()
    const ids = assignable.get(key) ?? new Set<string>()
    ids.add(id); assignable.set(key, ids)
  }
  const rosterNames = new Map<string, number>()
  for (const record of records) {
    if (record.kind !== 'member') continue
    const name = sourceName((record.payload as { fields: Record<string, Json> }).fields).toLowerCase()
    rosterNames.set(name, (rosterNames.get(name) ?? 0) + 1)
  }
  for (const member of files.users ? [] : people) {
    if (member.admitted && member.operatorStatus === 'active' && ['owner', 'lead', 'maintainer'].includes(member.role)) addAssignee(member.name, member.id)
  }
  const assigneeFor = (name: string) => {
    if (files.users && rosterNames.get(name.toLowerCase()) !== 1) return null
    const ids = assignable.get(name.toLowerCase())
    return ids?.size === 1 ? [...ids][0] : null
  }
  const emailSeen = new Set<string>()
  const existingAssets = await all<{ id: string; name: string }>(env, 'SELECT id, name FROM gk_assets WHERE retired_at IS NULL')
  const existingAssetIds = new Set(existingAssets.map(asset => asset.id))
  // ASSET-004: imported criticality and work categories map onto the central catalog.
  const catalog = await codeList(env)
  const claimed = new Map((await all(env, 'SELECT target_kind, target_id, record_json FROM ik_provenance WHERE destination = ? AND reversed = 0', destination)).map(row => [`${row.target_kind}:${row.target_id}`, JSON.parse(row.record_json).sourceIdentity as string]))

  const rejected: Preview['rejected'] = [], attention: Preview['attention'] = []
  const create = { assets: 0, meters: 0, readings: 0, parts: 0, work: 0 }
  let unchanged = 0
  // Counts what the apply would write: a row an earlier apply already holds is unchanged, not created again.
  const tally = { asset: 'assets', meter: 'meters', reading: 'readings', part: 'parts', work: 'work' } as const
  const counted = (kind: keyof typeof tally, targetId: string) => { if (claimed.has(`${kind}:${targetId}`)) unchanged++; else create[tally[kind]]++ }
  const at = (source: SourceRecord) => `${source.location.artifact} row ${source.location.row}`
  const reject = (source: SourceRecord, reason: string) => {
    rejected.push({ location: at(source), sourceId: source.sourceId, entity: source.kind, reason })
    return { effects: [], rejection: reason }
  }
  const notice = (source: SourceRecord, reason: string, field?: string) => attention.push({ location: at(source), sourceId: source.sourceId, reason, ...(field ? { field } : {}) })
  const matched = new Set<string>()
  const conflict = (kind: string, id: string, source: SourceRecord) => { const owner = claimed.get(`${kind}:${id}`); return owner !== undefined && owner !== sourceIdentity(destination, namespace, source.kind, source.sourceId) }
  const effect = (targetKind: string, targetId: string, value: Record<string, Json>): TargetEffect => ({ targetKind, targetId, value })
  const today = localNow(actor.zone)

  // Pre-pass over assets: the first row per MaintainX ID wins; tags and names are resolved once.
  const assetRows = new Map<string, number>(), assetsByName = new Map<string, string[]>(), tagsSeen = new Map<string, number>()
  const assetTable = tables.assets!
  for (const row of assetTable.rows) {
    const id = assetTable.read.get(row.cells, 'ID')
    if (!id || assetRows.has(id)) continue
    assetRows.set(id, row.row)
    const name = assetTable.read.get(row.cells, 'Name').toLowerCase()
    if (name) assetsByName.set(name, [...(assetsByName.get(name) ?? []), targetIds.asset(id)])
  }
  const partNumbers = new Set<string>()
  const partRows = new Map<string, number>()
  for (const row of tables.parts?.rows ?? []) { const id = tables.parts!.read.get(row.cells, 'ID'); if (id && !partRows.has(id)) partRows.set(id, row.row) }
  const workRows = new Map<string, number>()
  for (const row of tables.work?.rows ?? []) { const id = tables.work!.read.get(row.cells, 'ID'); if (id && !workRows.has(id)) workRows.set(id, row.row) }
  // Assets an earlier apply of this same export created are the same assets, not a second match.
  for (const asset of existingAssets) { const ids = assetsByName.get(asset.name.toLowerCase()) ?? []; if (!ids.includes(asset.id)) assetsByName.set(asset.name.toLowerCase(), [...ids, asset.id]) }
  const acceptedAssets = new Set<string>()
  const meterAsset = new Map<string, string>()
  const counterRejections = readings ? counterOrder(readings, parse, today, priorReadings.filter(row => !submittedReadings.has(row.id))) : new Map<number, string>()

  const plan = await planD1Import({ artifacts, records, diagnostics: [] }, {
    version: mappingVersion,
    map(source) {
      if (source.kind === 'plan') {
        const archived = (source.payload as { fields: Record<string, Json> }).fields.archivedAt
        return reject(source, archived ? 'archived maintenance plan retained as source only; no schedule activated' : 'maintenance plan has no reviewed Gasket recurrence, asset and procedure mapping')
      }
      if (source.kind === 'member') {
        const { id, duplicate, fields } = source.payload as { id: string; duplicate: boolean; fields: Record<string, Json> }
        if (!id) return reject(source, 'no valid MaintainX user ID')
        if (duplicate) return reject(source, 'duplicate MaintainX user ID')
        const mapped = person(fields)
        if ('reason' in mapped) return reject(source, mapped.reason!)
        const { name, email } = mapped, targetId = targetIds.member(id), existing = byEmail.get(email)
        if (emailSeen.has(email)) return reject(source, 'duplicate email in this roster')
        emailSeen.add(email)
        if (existing?.role === 'owner' && fields.role === 'ADMIN' && existing.admitted && existing.operatorStatus === 'active') {
          addAssignee(name, existing.id)
          matched.add(source.sourceId)
          if (existing.name !== name) notice(source, 'existing Gasket owner display name retained', 'firstName/lastName')
          return { effects: [], unmapped: [{ reason: 'Existing installation owner matched by email; existing access retained.' }] }
        }
        if (fields.role !== 'MEMBER' || fields.customRole) return reject(source, 'source role needs an explicit Gasket access decision; only standard Full Users are enrolled')
        if (fields.removedFromOrganization !== false || fields.customRole !== null) return reject(source, 'standard Full User access is unconfirmed; include current user detail with removedFromOrganization false and customRole null')
        if (existing && (existing.id !== targetId || existing.role !== 'maintainer' || !existing.admitted || existing.operatorStatus !== 'active')) return reject(source, 'email already belongs to a Gasket account; existing access is unchanged')
        if (conflict('member', targetId, source)) return reject(source, 'source user ID is already associated with a different account')
        addAssignee(name, targetId)
        for (const field of ['phoneNumber', 'hourlyRate', 'extraFields']) if (fields[field] != null) notice(source, 'retained in source only', field)
        return { effects: [effect('member', targetId, { name, email, role: 'maintainer', createdAt: Date.parse(String(fields.createdAt)) })] }
      }
      const rowNumber = source.location.row!
      const payload = source.payload as { duplicate?: boolean; cells: Record<string, string> }
      const header = Object.keys(payload.cells), values = Object.values(payload.cells), read = columns(header)
      const get = (name: string) => read.get(values, name)
      const currencyIssue = () => {
        const currencies = [sourceCurrency, get('Currency').toUpperCase(), get('Currency Code').toUpperCase()].filter(Boolean)
        if (!currencies.length) return 'source currency is unspecified; confirm USD to import monetary values'
        if (currencies.some(currency => currency !== 'USD')) return 'source currency is not USD; no conversion applied'
      }
      const fieldsOnly = (carried: string[]) => {
        const native = new Set(carried)
        for (const field of header) {
          if (!get(field) || native.has(field)) continue
          const reason = /^(Attachments|Thumbnail)$/i.test(field) ? 'link retained in source only; original file bytes were not supplied'
            : /URL$/i.test(field) ? 'source link retained; still requires MaintainX access'
            : 'retained in source only'
          notice(source, reason, field)
        }
      }
      if (source.kind === 'assetStatus') {
        const id = get('ID')
        if (!id || payload.duplicate) return reject(source, id ? 'duplicate asset status ID' : 'missing asset status ID')
        if (get('Status').toLowerCase() !== 'offline') return reject(source, 'status is not an Offline episode; no downtime is inferred')
        if (!get('Ended At') || /^current$/i.test(get('Ended At'))) return reject(source, 'ongoing outage requires a current site-state decision; no live downtime was opened')
        const asset = targetIds.asset(get('Asset ID'))
        if (!acceptedAssets.has(asset) && !existingAssetIds.has(asset)) return reject(source, 'asset ID does not resolve to a carried asset')
        const start = parse(get('Started At')), end = parse(get('Ended At'))
        const from = instant(get('Started At')), to = instant(get('Ended At')), recordedAt = instant(get('Created on'))
        const minutes = from !== null && to !== null ? (to - from) / 60_000 : null
        if (!start || !end || end <= start || end > today || minutes === null || minutes <= 0 || !Number.isInteger(minutes) || recordedAt === null) return reject(source, 'asset outage requires ordered, nonfuture dates and a whole-minute duration with source creation time')
        const type = get('Downtime Type').toLowerCase()
        if (!['planned', 'unplanned'].includes(type)) return reject(source, 'downtime type must be Planned or Unplanned')
        fieldsOnly(['ID', 'Asset ID', 'Asset Name', 'Status', 'Started At', 'Ended At', 'Note', 'Created by', 'Created on', 'Downtime Type'])
        return { effects: [effect('downtime', targetIds.downtime(id), { asset_id: asset, started_on: start, ended_on: end, minutes,
          reason: get('Note') || `MaintainX asset status #${id}`, recorded_by: `MaintainX: ${get('Created by') || 'unknown'}`, recorded_at: recordedAt, planned: type === 'planned' ? 1 : 0 })] }
      }
      if (source.kind === 'asset') {
        const id = get('ID'), name = get('Name'), location = get('Location')
        if (!id) return reject(source, 'no MaintainX ID')
        if (assetRows.get(id) !== rowNumber) return reject(source, `duplicate of row ${assetRows.get(id)} (same MaintainX ID)`)
        if (!name) return reject(source, 'no asset name')
        if (!location) return reject(source, 'no location: set it in MaintainX and export again, or register the asset in Gasket')
        const tag = get('QR/Barcode') || `MX-${id}`
        if (occupiedTags.has(tag.toLowerCase()) && occupiedTags.get(tag.toLowerCase()) !== targetIds.asset(id)) return reject(source, `asset tag ${tag} is already used by an asset registered in Gasket`)
        if (tagsSeen.has(tag.toLowerCase())) return reject(source, `asset tag ${tag} is also used by row ${tagsSeen.get(tag.toLowerCase())}`)
        const criticality = matchCode(catalog, 'criticality', get('Criticality') || 'normal')
        if (!criticality) return reject(source, `criticality "${get('Criticality')}" is not a criticality level in Gasket: add it, or an import name for a level, under Codes`)
        const targetId = targetIds.asset(id)
        if (conflict('asset', targetId, source)) return reject(source, 'already moved in earlier with different values; edit the asset in Gasket instead')
        const category = get('Types').split(',')[0]?.trim() || null
        let customValues: Record<string, Json>
        try { customValues = custom.values(payload.cells, category) }
        catch (error) { if (!(error instanceof GasketError)) throw error; return reject(source, error.code) }
        tagsSeen.set(tag.toLowerCase(), rowNumber)
        acceptedAssets.add(targetId)
        const notes = [get('Description'), get('Notes'), [get('Manufacturer'), get('Model'), get('Year')].filter(Boolean).join(' '), get('Parent') ? `Parent asset in MaintainX: ${get('Parent')}` : ''].filter(Boolean).join('\n') || null
        if (get('Parent')) notice(source, 'parent retained as a note; the asset is not placed in a hierarchy', 'Parent')
        if (/offline/i.test(get('Status'))) notice(source, 'Offline in MaintainX: record downtime in Gasket if still down', 'Status')
        const custodian = get('Teams Assigned to').split(',')[0]?.trim() || null
        fieldsOnly(['ID', 'Name', 'QR/Barcode', 'Serial Number', 'Location', 'Types', 'Criticality', 'Description', 'Notes', 'Parent', 'Manufacturer', 'Model', 'Year', 'Status', 'Teams Assigned to', ...custom.preview.columns.filter(column => column.fieldId).map(column => column.column)])
        if (get('Status') && !/offline/i.test(get('Status'))) notice(source, 'source status retained; native asset state is not asserted', 'Status')
        if (custodian) notice(source, 'first assigned team copied into custodian text; no Gasket team linked', 'Teams Assigned to')
        if (get('Types').includes(',')) notice(source, 'first type mapped to category; other types are retained only in source', 'Types')
        counted('asset', targetId)
        return { effects: [effect('asset', targetId, { tag, name, serial: get('Serial Number') || null, location, custodian, category, criticality: criticality.key, notes, ...(Object.keys(customValues).length ? { customValues } : {}) })] }
      }
      if (source.kind === 'part') {
        const id = get('ID'), name = get('Name')
        if (!id) return reject(source, 'no MaintainX ID')
        if (partRows.get(id) !== rowNumber) return reject(source, `duplicate of row ${partRows.get(id)} (same MaintainX ID)`)
        if (!name) return reject(source, 'no part name')
        const number = get('Part Numbers').split(',')[0]?.trim() || `MX-${id}`
        if (partNumbers.has(number.toLowerCase())) return reject(source, 'part number is already used by another row in this export')
        if (occupiedNumbers.has(number.toLowerCase()) && occupiedNumbers.get(number.toLowerCase()) !== targetIds.part(id)) return reject(source, `part number ${number} is already used by a part entered in Gasket`)
        let opening: number, minimum: number
        try { opening = toMilli(get('Quantity'), 'quantity', { allowZero: true }) } catch { return reject(source, `quantity "${get('Quantity')}" is not a number of at most three decimal places`) }
        try { minimum = toMilli(get('Minimum Quantity') || '0', 'minimum', { allowZero: true }) } catch { return reject(source, `minimum quantity "${get('Minimum Quantity')}" is not a number of at most three decimal places`) }
        const targetId = targetIds.part(id)
        if (conflict('part', targetId, source)) return reject(source, 'already moved in earlier with different values')
        const unitPrice = cents(get('Unit Cost')), sourceTotal = cents(get('Total Cost'))
        if (unitPrice === undefined || sourceTotal === undefined) return reject(source, 'Unit Cost or Total Cost is not a supported USD amount')
        const issue = currencyIssue()
        if ((unitPrice !== null || sourceTotal !== null) && issue) return reject(source, issue)
        if (opening === 0 && sourceTotal) return reject(source, 'nonzero Total Cost for zero opening quantity')
        const value = unitPrice === null ? null : (BigInt(unitPrice) * BigInt(opening) + 500n) / 1000n
        if (value !== null && value > BigInt(Number.MAX_SAFE_INTEGER)) return reject(source, 'opening valuation exceeds supported cents')
        const openingValueCents = value === null ? sourceTotal : Number(value)
        if (sourceTotal !== null && sourceTotal !== openingValueCents) return reject(source, 'Total Cost differs from Quantity multiplied by Unit Cost')
        partNumbers.add(number.toLowerCase())
        fieldsOnly(['ID', 'Name', 'Part Numbers', 'Quantity', 'Minimum Quantity', 'Location', 'Unit Cost', 'Total Cost'])
        if (get('Part Numbers').includes(',')) notice(source, 'first part number used; alternate numbers retained only in source', 'Part Numbers')
        counted('part', targetId)
        return { effects: [effect('part', targetId, { number, name, unit: 'each', minimumMilli: minimum, location: get('Location') || null, openingMilli: opening, ...(openingValueCents !== null ? { openingValueCents, openingUnitCents: unitPrice } : {}) })] }
      }
      if (source.kind === 'work') {
        const id = get('ID')
        if (!id) return reject(source, 'no MaintainX ID')
        if (workRows.get(id) !== rowNumber) return reject(source, `duplicate of row ${workRows.get(id)} (same MaintainX ID)`)
        const assetFor: Parameters<typeof mapWork>[1]['assetFor'] = (assetId, assetName) => {
          // By MaintainX asset ID when the export carries it, else by exact name, as meters are.
          const byId = assetId ? targetIds.asset(assetId) : null
          if (byId) return acceptedAssets.has(byId) || existingAssetIds.has(byId) ? { id: byId } : { refused: `asset ${assetId} (${assetName || 'no name'}) is not in this move-in or in Gasket` }
          if (!assetName) return { refused: 'no asset: work on a location alone is not carried' }
          const matches = (assetsByName.get(assetName.toLowerCase()) ?? []).filter(candidate => acceptedAssets.has(candidate) || existingAssetIds.has(candidate))
          return matches.length === 1 ? { id: matches[0] } : { refused: matches.length ? `asset name "${assetName}" matches more than one asset` : `asset "${assetName}" is not in this move-in or in Gasket` }
        }
        const targetId = targetIds.work(id)
        if (isOpenWork(get('Status'))) {
          if (claimed.has(`work:${targetId}`)) return reject(source, 'source work is already in completed history; reopening needs review')
          const mapped = mapOpenWork(get, { parse, today, assetFor, assigneeFor, creationTime(text) {
            const time = instant(text)
            return time !== null && time <= Date.now() ? time : null
          } })
          if ('refused' in mapped) return reject(source, mapped.refused)
          fieldsOnly(['ID', 'Title', 'Status', 'Priority', 'Work Type', 'Description', 'Asset', 'Asset ID', 'Location', 'Assigned to', 'Created by', 'Created on', 'Due Date'])
          if (get('Due Date').includes(':')) notice(source, 'native due day retained; exact due time remains in the export', 'Due Date')
          return { effects: [effect('open', targetId, mapped.value)] }
        }
        if (claimed.has(`open:${targetId}`)) return reject(source, 'source work is already native open work; reconcile its status in Gasket before cutover')
        const mapped = mapWork(get, { parse, today, assetFor })
        if ('refused' in mapped) return reject(source, mapped.refused)
        const issue = currencyIssue()
        if (issue && ['partsCents', 'laborCents', 'otherCents'].some(key => mapped.value[key] !== null)) return reject(source, issue)
        // The first category that is a failure mode code (by key, label or import name) classifies it; otherwise it moves in unclassified.
        const categories = String(mapped.value.categories ?? '').split(',').map(name => name.trim()).filter(Boolean)
        const failureMode = categories.map(name => matchCode(catalog, 'failure_mode', name)).find(Boolean) ?? null
        if (categories.length && !failureMode) notice(source, `#${id} ${mapped.value.title}: no failure mode code matches its categories (${categories.join(', ')}); it moves in unclassified`, 'Categories')
        mapped.value.failureMode = failureMode?.id ?? null
        if (conflict('work', targetId, source)) return reject(source, 'already moved in earlier with different values')
        fieldsOnly(['ID', 'Title', 'Status', 'Work Type', 'Description', 'Asset', 'Asset ID', 'Completed on', 'Completed by', 'Assigned to', 'Categories', 'Recurrence', 'Schedule', 'Total Parts Cost', 'Total Time Cost', 'Additional Costs'])
        if (get('Recurrence') || get('Schedule')) notice(source, 'recurrence copied as history text; no schedule was created', 'Recurrence')
        counted('work', targetId)
        return { effects: [effect('work', targetId, mapped.value)] }
      }
      if (source.kind === 'meter') {
        const id = get('Meter ID'), assetName = get('Asset Name').toLowerCase()
        const matches = (assetsByName.get(assetName) ?? []).filter(candidate => acceptedAssets.has(candidate) || existingAssetIds.has(candidate))
        if (matches.length !== 1) return reject(source, matches.length ? `asset name "${get('Asset Name')}" matches more than one asset` : `asset "${get('Asset Name')}" is not in this move-in or in Gasket`)
        const unit = get('Unit of Measure (U/M)') || 'units'
        const kind = COUNTER_UNITS.test(unit) ? 'counter' : 'gauge'
        const targetId = targetIds.meter(id)
        if (conflict('meter', targetId, source)) return reject(source, 'already moved in earlier with different values')
        meterAsset.set(id, matches[0])
        counted('meter', targetId)
        return { effects: [effect('meter', targetId, { asset: matches[0], name: get('Meter Name') || `Meter ${id}`, unit, kind })] }
      }
      // A manual reading.
      const meterId = get('Meter ID')
      if (!meterAsset.has(meterId)) return reject(source, `its meter (${get('Meter Name') || meterId}) was not moved in`)
      let value: string
      try { value = meterNumber(get('Reading')) } catch { return reject(source, `reading "${get('Reading')}" is not a number`) }
      const takenOn = parse(get('Entered On'))
      if (!takenOn) return reject(source, `Entered On "${get('Entered On')}" is not a date and time Gasket can read`)
      if (takenOn > today) return reject(source, 'reading is dated in the future')
      if (counterRejections.has(rowNumber)) return reject(source, counterRejections.get(rowNumber)!)
      const targetId = targetIds.reading(meterId, source.sourceId)
      if (conflict('reading', targetId, source)) return reject(source, 'already moved in earlier')
      fieldsOnly(['Meter ID', 'Meter Name', 'Asset Name', 'Unit of Measure (U/M)', 'Reading', 'Entered On', 'Entered By'])
      counted('reading', targetId)
      return { effects: [effect('reading', targetId, { meter: targetIds.meter(meterId), asset: meterAsset.get(meterId)!, value, takenOn, enteredBy: `MaintainX: ${get('Entered By') || 'unknown'}` })] }
    },
  }, context)

  const conflicts: Preview['conflicts'] = []
  const entities: Preview['entities'] = {}
  for (const entry of plan.entries) {
    const previous = prior.get(entry.identity)
    if (previous && (previous.source_hash !== entry.source.payloadHash || previous.effects_hash !== sha256(canonicalJson(entry.effects)))) {
      conflicts.push({ sourceId: entry.source.sourceId, location: at(entry.source), reason: 'Previously journaled source ID has different source content or native mapping. Review the earlier move-in before applying.' })
    }
    const kind = entry.source.kind
    const count = entities[kind] ??= { input: 0, create: 0, unchanged: 0, notCarried: 0 }
    count.input++
    const target = entry.effects[0]
    if (target && !claimed.has(`${target.targetKind}:${target.targetId}`)) count.create++
    else if (target || matched.has(entry.source.sourceId)) count.unchanged++
    else count.notCarried++
  }
  const preview: Preview = {
    fingerprint: plan.fingerprint, counts: plan.counts as unknown as Json, create, unchanged, rejected, attention, entities, conflicts,
    gaps: [
      'MaintainX asset hierarchy, teams, vendors, costs, depreciation and attachments are not carried; parents are kept as a note for a lead to place on the asset page.',
      'Asset custom columns move into existing Gasket fields selected below. A unique, exact field-name match is selected automatically. Unmapped columns are retained in the original export only. Choices use exact option names; multiple choices use a comma-separated cell or JSON array. Dates use YYYY-MM-DD; booleans use yes, no, true or false.',
      'The custodian is MaintainX\'s first assigned team; change it in Gasket where a named person is responsible.',
      ...(files.parts ? ['MaintainX parts have no unit column: every part arrives in "each". Change units before the first count if needed.', 'Opening stock is MaintainX\'s Quantity on the day of export: count the shelves in Gasket after moving in.'] : ['No part export: add parts in Gasket.']),
      ...(files.readings ? ['Meters whose unit is hours, kilometres, miles, cycles or starts are counters (they never go down); every other meter is a gauge.'] : ['No meter-reading export: add meters to assets in Gasket.']),
      ...(files.work ? ['Completed work moves in as asset history. Eligible Open and In Progress rows become live work; recurrence and procedure details require separate mapping.'] : ['No work-order export: MaintainX work history is not moved in.']),
      'MaintainX procedures and PM schedules are not moved in: write checklists and schedules in Gasket.',
      'Keep MaintainX read-only until a lead has run one full preventive cycle in Gasket.',
    ],
    carry, customMapping: custom.preview,
  }
  return { plan, preview, context }
}

export async function previewImport(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'import.run')
  return (await build(env, actor, input)).preview
}

export async function applyImport(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'import.run')
  const reviewed = input.text('fingerprint', { max: 100 })
  const { plan, context, preview } = await build(env, actor, input)
  insist(plan.fingerprint === reviewed, 'reviewed_fingerprint_changed', 409)
  insist(!preview.conflicts.length, 'maintainx_source_conflicts', 409, { conflicts: preview.conflicts })
  // Repeating an apply returns its job; after an undo, applying again is a new job.
  const undone = (await one<{ n: number }>(env, "SELECT COUNT(*) AS n FROM ik_jobs WHERE destination = ? AND fingerprint = ? AND state IN ('undone', 'rolled_back')", destination, reviewed))!.n
  const reviewedContext = { ...context, reviewedFingerprint: reviewed, ...(undone ? { operationKey: `${reviewed}:${undone}` } : {}) }
  const job = await createD1ImportJob(plan, reviewedContext)
  if (job.state === 'completed') return {
    job: job.id, state: job.state, checkpoint: job.checkpoint, total: job.total,
    entities: preview.entities, rejected: preview.rejected, attention: preview.attention,
  }
  await commit(env, [stmt(env, 'INSERT OR IGNORE INTO gk_import_quality(job_id,reviewed_json,recorded_at) VALUES (?,?,?)', job.id, JSON.stringify({ fingerprint: reviewed, rejected: preview.rejected, attention: preview.attention, gaps: preview.gaps, entities: preview.entities }), now())], [])
  const result = await applyD1ImportBatches(job.id, reviewedContext)
  if (!await one(env, "SELECT 1 FROM gk_audit WHERE action = 'import.apply' AND subject = ?", job.id))
    await commit(env, [], { actor: actor.id, action: 'import.apply', subject: job.id, detail: { kit: 'maintainx', fingerprint: reviewed, counts: plan.counts } })
  return { job: job.id, state: result.state, checkpoint: result.checkpoint, total: result.total, entities: preview.entities, rejected: preview.rejected, attention: preview.attention }
}

async function undoBlockers(env: Bindings, jobId: string) {
  const rows = await all(env, 'SELECT target_kind, target_id, record_json FROM ik_provenance WHERE job_id = ? AND reversed = 0', jobId)
  const blockers: { kind: string; target: string; reason: string }[] = []
  for (const row of rows) {
    const recorded = JSON.parse(row.record_json)
    const current = await KINDS[row.target_kind].read(env.DB as never, row.target_id)
    if (!current) blockers.push({ kind: row.target_kind, target: row.target_id, reason: 'removed since the move-in' })
    else if ('dependents' in current.value) blockers.push({ kind: row.target_kind, target: row.target_id, reason: `${current.value.dependents} later Gasket record(s) depend on it` })
    else if (current.revision !== recorded.appliedRevision || sha256(canonicalJson(current.value as Json)) !== recorded.valueHash) blockers.push({ kind: row.target_kind, target: row.target_id, reason: 'edited since the move-in' })
  }
  return blockers
}

export async function importAction(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'import.run')
  const job = input.text('job', { max: 100 }), action = input.text('action', { max: 10 })
  const stored = await one<{ principal_id: string; state: string }>(env, 'SELECT principal_id,state FROM ik_jobs WHERE id=? AND destination=? AND namespace=? AND mapping_version=?', job, destination, namespace, mappingVersion)
  insist(stored, 'import_job_not_found', 404)
  const context = importContext(actor, env, stored.principal_id === 'role:site-manage')
  if (action === 'resume') {
    const result = await (stored.state === 'completed' ? readD1ImportJob(job, context) : resumeD1Import(job, context))
    const quality = await one<{ reviewed_json: string }>(env, 'SELECT reviewed_json FROM gk_import_quality WHERE job_id=?', job)
    return { ...result, ...(quality ? { receipt: JSON.parse(quality.reviewed_json) } : {}) }
  }
  insist(action === 'undo', 'invalid_action')
  const blockers = await undoBlockers(env, job)
  insist(!blockers.length, 'undo_blocked', 409, { blockers })
  const result = await undoD1Import(job, context)
  await commit(env, [], { actor: actor.id, action: 'import.undo', subject: job, detail: { state: result.state } })
  return { job, state: result.state }
}

export async function importJobs(env: Bindings, actor: Actor) {
  requireCapability(actor, 'import.run')
  const jobs = await all<{ id: string; at: number; detail: string | null; state: string; total: number; who: string; reviewed_json: string | null }>(env,
    `SELECT j.id, coalesce(a.at,q.recorded_at,0) AS at, a.detail, j.state, j.total, m.name AS who, q.reviewed_json
     FROM ik_jobs j LEFT JOIN gk_import_quality q ON q.job_id=j.id
     LEFT JOIN gk_audit a ON a.seq=(SELECT min(a2.seq) FROM gk_audit a2 WHERE a2.subject=j.id AND a2.action='import.apply')
     LEFT JOIN gk_members m ON m.id=a.actor
     WHERE j.destination=? AND j.namespace=? AND j.mapping_version=? AND (j.principal_id='role:import' OR ?='owner')
     ORDER BY at DESC,j.rowid DESC`, destination, namespace, mappingVersion, actor.role)
  const result = []
  for (const job of jobs) result.push({ id: job.id, appliedAt: job.at, by: job.who, state: job.state, counts: job.detail ? JSON.parse(job.detail).counts : null, effects: job.total, receipt: job.reviewed_json ? JSON.parse(job.reviewed_json) : null, blockers: job.state === 'completed' ? await undoBlockers(env, job.id) : [] })
  return result
}
