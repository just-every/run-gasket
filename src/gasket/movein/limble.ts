import { Buffer } from 'node:buffer'
import type { Bindings } from '../../auth.server'
import {
  applyD1ImportBatches, canonicalJson, createD1ImportJob, planD1Import, readD1ImportOriginals,
  resumeD1Import, rollbackD1Import, sha256, undoD1Import,
  type D1ImportContext, type ImportMapping, type Json, type SourceRecord, type TargetEffect,
} from '../../modules/import-kit/src/d1/index'
import { capabilitySql, requireCapability, type Actor } from '../actor'
import { all, AUDIT_INSERT, commit, GasketError, guard, insist, now, one, stmt } from '../core'
import { Input } from '../input'
import { codeList, matchCode } from '../codes'
import { holds, type Level } from '../hierarchy'
import { assetCustomMapping } from './maintainx-custom'
import { readSpreadsheet } from './spreadsheet'
import { ASSET_DEPENDENTS, gasketTargets } from './target'

const namespace = 'limble'
const destination = 'limble-register'
const legacyVersion = 'limble-assets-1'
const mappingVersion = 'limble-assets-2'
const MAX_BYTES = 10_000_000
const ID_COLUMN = 'Asset To Update (AssetID or Asset Name)'
const NOTE_FIELDS = ['Make', 'Up/Down', 'Purchase Date', 'Installation Date', 'Warranty Expiration']
const NATIVE_COLUMNS = new Set([
  ID_COLUMN, 'Asset ID', 'Asset Name', 'Parent Asset ID', 'Location', 'Serial Number', 'Model',
  'Category', 'Description', ...NOTE_FIELDS,
].map(name => name.toLowerCase()))
const validId = (id: string) => /^\d{1,56}$/.test(id) && /[1-9]/.test(id)
const assetId = (id: string) => sha256(`gasket:limble:asset:${id}`)

async function contextFor(env: Bindings, actor: Actor): Promise<D1ImportContext> {
  requireCapability(actor, 'import.run')
  // The owner ID binds review to this installation and lets its leads share jobs.
  const owner = await one<{ id: string }>(env, "SELECT id FROM oa_operators WHERE role='owner' ORDER BY created_at, id LIMIT 1")
  insist(owner, 'installation_owner_missing', 409)
  return {
    destination, namespace, mappingVersion, batchSize: 20, maxBatches: 3,
    authorization: { principalId: `role:import:${owner.id}`, predicate: () => capabilitySql(actor.sessionId, 'import.run') },
    storage: { database: env.DB as never, targets: limbleTargets(actor.id, mappingVersion) },
  }
}

function limbleTargets(importer: string, version: string): D1ImportContext['storage']['targets'] {
  const targets = gasketTargets(importer)
  // In-flight jobs retain the value shape their original fingerprint signed.
  const legacy = version === legacyVersion
  return {
    ...targets,
    async read(db, dest, kind, id) {
      const asset = await targets.read(db, dest, kind, id)
      if (!asset) return
      const row = await db.prepare('SELECT model, level, parent_id FROM gk_assets WHERE id=?').bind(id)
        .first<{ model: string | null; level: Level; parent_id: string | null }>()
      if (!row) return
      return { ...asset, value: { ...asset.value as Record<string, Json>, model: row.model,
        ...(legacy ? {} : { level: row.level, parentId: row.parent_id }) } }
    },
    matches(row, dest, kind, id) {
      const base = targets.matches(row, dest, kind, id)
      if (!row) return base
      const { model, level, parentId } = row.value as Record<string, Json>
      const hierarchy = legacy ? '' : ' AND level IS ? AND parent_id IS ?'
      return { sql: `(${base.sql}) AND EXISTS(SELECT 1 FROM gk_assets WHERE id=? AND model IS ?${hierarchy})`,
        params: [...base.params ?? [], id, model, ...(legacy ? [] : [level, parentId])] }
    },
    write(row) {
      const { model, level, parentId } = row.value as Record<string, Json>
      const fields = legacy
        ? { sql: 'UPDATE gk_assets SET model=? WHERE id=?', params: [model, row.targetId] }
        : {
          // The parent may have been written earlier in this batch. If it was
          // retired or changed after preview, the kit's native-row guard aborts.
          sql: `UPDATE gk_assets SET model=?,level=?,parent_id=? WHERE id=? AND
            (? IS NULL OR EXISTS(SELECT 1 FROM gk_assets WHERE id=? AND retired_at IS NULL
              AND level IN ('building','line','machine','component')))`,
          params: [model, level, parentId, row.targetId, parentId, parentId],
        }
      return [...targets.write(row), fields]
    },
  }
}

interface AssetTarget { id: string; tag: string; level: Level; retired_at: number | null }
type AssetClaim = { artifactHash: string; sourceHash: string; valueHash: string }
interface ImportRow {
  row: number
  id: string
  parent: string
  level: Level
  name: string
  location: string
  source: SourceRecord
  outcome: ReturnType<ImportMapping['map']>
  alreadyImported: boolean
}

// Visit each parent chain once. Put a same-file parent before its children so
// both forward checkpoints and reverse checkpoints respect the foreign key.
function orderRows(rows: ImportRow[], existing: Map<string, AssetTarget>, claimed: Map<string, AssetClaim>) {
  const byId = new Map(rows.filter(row => !row.outcome.rejection).map(row => [row.id, row]))
  const ordered: ImportRow[] = []
  const done = new Set<ImportRow>()
  for (const row of rows) {
    const chain: ImportRow[] = []
    const visiting = new Set<ImportRow>()
    let current: ImportRow | undefined = row
    while (current && !done.has(current) && !visiting.has(current)) {
      chain.push(current)
      visiting.add(current)
      current = current.outcome.effects.length && current.parent ? byId.get(current.parent) : undefined
    }
    const cycle = current && visiting.has(current)
    for (const item of chain.reverse()) {
      if (item.outcome.effects.length && item.parent) {
        const parentRow = byId.get(item.parent)
        const parentId = assetId(item.parent)
        const native = claimed.has(parentId) ? existing.get(parentId) : undefined
        const parentLevel = parentRow?.outcome.effects.length ? parentRow.level : native?.level
        const rejection = cycle ? 'Limble parent hierarchy contains a cycle'
          : !parentLevel ? `Limble parent ${item.parent} is missing or rejected`
          : native?.retired_at != null ? `Limble parent ${item.parent} is retired`
          : !holds(parentLevel, item.level) ? `Limble parent ${item.parent} cannot hold a ${item.level}` : undefined
        if (rejection) item.outcome = { effects: [], rejection }
      }
      done.add(item)
      ordered.push(item)
    }
  }
  return ordered
}

async function build(env: Bindings, actor: Actor, input: Input) {
  const context = await contextFor(env, actor)
  const defaultLocation = input.text('defaultLocation', { max: 160, optional: true })
  const file = input.has('export_b64')
    ? await Input.of({ assets: { filename: input.text('export_name'), base64: input.text('export_b64', { max: Math.ceil(MAX_BYTES / 3) * 4 }) } })
      .file('assets', { maxBytes: MAX_BYTES })
    : await input.file('assets', { maxBytes: MAX_BYTES })
  insist(file, 'Choose a Limble asset list')
  insist(/\.(csv|xlsx)$/i.test(file.filename), 'Choose a CSV or XLSX Limble asset list')
  const sheets = await readSpreadsheet(file.bytes, file.filename)
  insist(sheets.length === 1, 'Use the Limble asset list with one worksheet')
  const [sheet] = sheets
  const [head = [], ...sourceRows] = sheet.rows
  const header = head.map(name => name.trim())
  const named = header.filter(Boolean).map(name => name.toLowerCase())
  insist(named.length === new Set(named).size, 'The Limble asset list has duplicate column names')
  const columns = new Map(header.map((name, index) => [name.toLowerCase(), index]))
  const column = (name: string) => columns.get(name.toLowerCase())
  const idColumn = column(ID_COLUMN) ?? column('Asset ID')
  insist(idColumn !== undefined && column('Asset Name') !== undefined, `Expected “${ID_COLUMN}” and “Asset Name” from the Limble asset list`)

  const hash = sha256(file.bytes), base64 = Buffer.from(file.bytes).toString('base64')
  const otherHeaders = header.filter((name, index) => name && (!NATIVE_COLUMNS.has(name.toLowerCase())
    || (name.toLowerCase() === 'asset id' && index !== idColumn)))
  const custom = await assetCustomMapping(env, Input.of({}), otherHeaders)
  const attention = custom.preview.columns.map(({ column, fieldId }) => {
    const field = custom.preview.fields.find(field => field.id === fieldId)
    return { field: column, reason: field ? `Maps to Gasket custom field “${field.name}”.` : 'Retained in the original export only.' }
  })
  if (column('Parent Asset ID') !== undefined) attention.push({ field: 'Parent Asset ID', reason: 'Gasket places root assets at machine level and linked children at component level.' })
  const criticality = matchCode(await codeList(env), 'criticality', 'normal')
  const existing = new Map((await all<AssetTarget>(env, 'SELECT id,tag,level,retired_at FROM gk_assets')).map(asset => [asset.id, asset]))
  const tags = new Map([...existing.values()].map(asset => [asset.tag.toLowerCase(), asset.id]))
  const claimed = new Map((await all<{ target_id: string; record_json: string }>(env,
    "SELECT target_id,record_json FROM ik_provenance WHERE destination=? AND target_kind='asset' AND reversed=0", destination))
    .map(row => [row.target_id, JSON.parse(row.record_json) as AssetClaim]))
  const seen = new Set<string>()
  const rows: ImportRow[] = []

  for (const [index, cells] of sourceRows.entries()) {
    const row = sheet.rowNumbers?.[index + 1] ?? index + 2, id = cells[idColumn]?.trim() ?? ''
    const get = (name: string) => cells[column(name) ?? -1]?.trim() ?? ''
    const payload = Object.fromEntries(cells.flatMap((cell, i) => header[i] ? [[header[i], cell]] : []))
    const payloadHash = sha256(canonicalJson(payload))
    const targetId = assetId(id), tag = `LIM-${id}`
    const parentValue = get('Parent Asset ID')
    const parent = /^0+$/.test(parentValue) ? '' : parentValue
    const level = parent ? 'component' : 'machine'
    const name = get('Asset Name'), location = get('Location') || defaultLocation
    const prior = claimed.get(targetId)
    let outcome: ImportRow['outcome'] = { effects: [] }
    try {
      insist(validId(id), 'A numeric Limble asset ID is required')
      insist(!seen.has(id), `Duplicate Limble asset ID ${id}`)
      seen.add(id)
      insist(!cells.some((cell, i) => cell.trim() && !header[i]), 'Row has values without column headings')
      insist(!prior || prior.sourceHash === payloadHash,
        `Limble asset ${id} was already imported with different source values. Review changes on the existing Gasket asset.`)
      if (!prior || prior.artifactHash === hash) {
        insist(!parent || validId(parent), 'Parent Asset ID must be a numeric Limble asset ID')
        insist(name && name.length <= 160, 'Asset Name is required and must be at most 160 characters')
        insist(location && location.length <= 160, 'Enter a default location for rows without a Location')
        insist(!tags.has(tag.toLowerCase()) || tags.get(tag.toLowerCase()) === targetId, `Asset tag ${tag} is already in use`)
        insist(!existing.has(targetId) || prior, `Asset ID ${id} is already in use`)
        insist(criticality, 'An active Normal criticality is required in Gasket')
        const serial = get('Serial Number') || null, model = get('Model') || null, category = get('Category') || null
        insist((serial?.length ?? 0) <= 120 && (model?.length ?? 0) <= 120 && (category?.length ?? 0) <= 80, 'Serial Number, Model or Category exceeds Gasket’s field limit')
        const notes = [get('Description'), ...NOTE_FIELDS.flatMap(field =>
          get(field) ? [`Limble ${field}: ${get(field)}`] : [])].filter(Boolean).join('\n')
        insist(notes.length <= 2000, 'Combined asset notes exceed 2,000 characters')
        const customValues = custom.values(payload, category)
        const value = { tag, name, location, serial, model, category, custodian: null, criticality: criticality.key,
          level, parentId: parent ? assetId(parent) : null, notes: notes || null,
          ...(Object.keys(customValues).length ? { customValues } : {}) }
        insist(!prior || prior.valueHash === sha256(canonicalJson(value)),
          `Limble asset ${id} was already imported with a different mapping. Review changes on the existing Gasket asset.`)
        const effect: TargetEffect = { targetKind: 'asset', targetId, value }
        outcome = { effects: [effect] }
      }
    } catch (error) {
      if (!(error instanceof GasketError)) throw error
      outcome = { effects: [], rejection: error.code }
    }
    rows.push({ row, id, parent, level, name, location, outcome, alreadyImported: Boolean(prior),
      source: { namespace, kind: 'asset', sourceId: '', payload, payloadHash, artifactHash: hash,
        location: { artifact: file.filename, pointer: sheet.name, row } } })
  }

  const outcomes = new Map<string, ImportRow['outcome']>()
  const records = orderRows(rows, existing, claimed).map(row => {
    row.source.sourceId = row.outcome.effects.length ? `asset:${row.id}`
      : `row:${hash}:${row.row}:${row.outcome.rejection ? 'rejected' : 'already-imported'}`
    outcomes.set(row.source.sourceId, row.outcome)
    return row.source
  })
  const accepted = rows.filter(row => !row.outcome.rejection).map(({ row, id, parent, name, location, alreadyImported }) =>
    ({ row, tag: `LIM-${id}`, parent: parent ? `LIM-${parent}` : '', name, location, alreadyImported }))
  const rejected = rows.flatMap(({ row, outcome }) => outcome.rejection ? [{ row, reason: outcome.rejection }] : [])
  const plan = await planD1Import({
    artifacts: [{ name: file.filename, sha256: hash, size: file.bytes.length, original: { status: 'available', base64 } }],
    records, diagnostics: attention.map(({ field, reason }) => ({ severity: 'warning', code: 'LIMBLE_FIELD', field, message: reason })),
  }, { version: mappingVersion, map: source => outcomes.get(source.sourceId)! }, context)
  return { plan, context, preview: { fingerprint: plan.fingerprint, sourceSha256: hash, accepted, rejected, attention,
    carry: { export_b64: base64, export_name: file.filename, defaultLocation } } }
}

export async function previewLimble(env: Bindings, actor: Actor, input: Input) {
  return (await build(env, actor, input)).preview
}

const accessGuard = (env: Bindings, actor: Actor) => {
  const { sql, params } = capabilitySql(actor.sessionId, 'import.run')
  return guard(env, 'import_authority_changed', sql, ...params)
}

export async function applyLimble(env: Bindings, actor: Actor, input: Input) {
  const { plan, context, preview } = await build(env, actor, input)
  const reviewed = input.text('fingerprint', { max: 100 })
  insist(plan.fingerprint === reviewed, 'reviewed_fingerprint_changed', 409)
  insist(preview.accepted.length, 'No Limble assets are ready to apply')
  const undone = (await one<{ n: number }>(env, "SELECT COUNT(*) AS n FROM ik_jobs WHERE destination=? AND principal_id=? AND fingerprint=? AND state IN ('undone','rolled_back')",
    destination, context.authorization.principalId, reviewed))!.n
  const reviewedContext = { ...context, reviewedFingerprint: reviewed, ...(undone ? { operationKey: `${reviewed}:${undone}` } : {}) }
  const job = await createD1ImportJob(plan, reviewedContext)
  const quality = { fingerprint: reviewed, filename: preview.carry.export_name, sha256: preview.sourceSha256,
    rejected: preview.rejected, attention: preview.attention }
  const audit = AUDIT_INSERT.replace('VALUES (', 'SELECT ').replace(/\)$/, ' WHERE NOT EXISTS(SELECT 1 FROM gk_import_quality WHERE job_id=?)')
  await commit(env, [accessGuard(env, actor),
    stmt(env, audit, now(), actor.id, actor.id, 'limble.apply', job.id, JSON.stringify({ fingerprint: reviewed, counts: plan.counts }), job.id),
    stmt(env, 'INSERT OR IGNORE INTO gk_import_quality(job_id,reviewed_json,recorded_at) VALUES(?,?,?)', job.id, JSON.stringify(quality), now()),
  ], [])
  const result = await applyD1ImportBatches(job.id, reviewedContext)
  return { job: job.id, state: result.state }
}

interface LimbleJob {
  id: string
  state: string
  checkpoint: number
  total: number
  filename: string | null
  mapping_version: string
}

const LIMBLE_ASSET_REFERENCES = [
  'gk_asset_contacts', 'gk_asset_lifecycle', 'gk_asset_states', 'gk_bom_revisions', 'gk_comments',
  'gk_connector_subscriptions', 'gk_documents', 'gk_findings', 'gk_loss_rates', 'gk_notices',
  'gk_readings', 'gk_request_targets', 'gk_requests', 'gk_requisitions', 'gk_route_stops', 'gk_service_agreements',
]

async function jobContext(env: Bindings, actor: Actor, id: string) {
  const context = await contextFor(env, actor)
  const job = await one<LimbleJob>(env,
    'SELECT id,state,mapping_version,checkpoint FROM ik_jobs WHERE id=? AND destination=? AND namespace=? AND principal_id=?',
    id, destination, namespace, context.authorization.principalId)
  insist(job, 'import_job_not_found', 404)
  const version = job.mapping_version
  return { job, context: version === mappingVersion ? context : {
    ...context, mappingVersion: version, storage: { ...context.storage, targets: limbleTargets(actor.id, version) },
  } }
}

export async function limbleBlockers(env: Bindings, id: string) {
  const assets = await all<{ tag: string | null; target: string; edited: number; dependent: number }>(env, `
    SELECT a.tag,p.target_id AS target,(a.id IS NULL OR a.revision<>1 OR a.import_revision IS NOT json_extract(p.record_json,'$.appliedRevision')) AS edited,
      (${ASSET_DEPENDENTS.replaceAll('?', 'a.id')} > 0
        OR EXISTS(SELECT 1 FROM gk_assets child WHERE child.parent_id=a.id AND NOT EXISTS(
          SELECT 1 FROM ik_provenance c WHERE c.job_id=p.job_id AND c.target_kind='asset' AND c.target_id=child.id AND c.reversed=0))
        OR ${LIMBLE_ASSET_REFERENCES.map(table => `EXISTS(SELECT 1 FROM ${table} r WHERE r.asset_id=a.id)`).join(' OR ')}) AS dependent
    FROM ik_provenance p LEFT JOIN gk_assets a ON a.id=p.target_id
    WHERE p.job_id=? AND p.target_kind='asset' AND p.reversed=0`, id)
  return assets.flatMap(asset => asset.dependent || asset.edited ? [{
    asset: asset.tag ?? asset.target, reason: asset.dependent ? 'Later Gasket records depend on this asset.' : 'This asset changed after import.',
  }] : [])
}

export async function limbleAction(env: Bindings, actor: Actor, input: Input) {
  const id = input.text('job', { max: 100 }), action = input.text('action', { max: 10 })
  const { job, context } = await jobContext(env, actor, id)
  insist(action === 'resume' || action === 'undo' || action === 'rollback', 'invalid_action')
  const reversing = action !== 'resume' || ['undoing', 'rolling_back'].includes(job.state)
  if (reversing) {
    const blockers = await limbleBlockers(env, id)
    insist(!blockers.length, 'undo_blocked', 409, { blockers })
  }
  let result
  try {
    const run = action === 'undo' ? undoD1Import : action === 'rollback' ? rollbackD1Import : resumeD1Import
    result = await run(id, context)
  } catch (error) {
    if (reversing && error instanceof Error && /FOREIGN KEY constraint failed/.test(error.message)) {
      throw new GasketError('undo_blocked', 409)
    }
    throw error
  }
  if (result.state !== job.state || result.checkpoint !== job.checkpoint) {
    await commit(env, [], { actor: actor.id, action: `limble.${action}`, subject: id,
      detail: { state: result.state, checkpoint: result.checkpoint } })
  }
  return { job: id, state: result.state }
}

export async function limbleJobs(env: Bindings, actor: Actor) {
  const context = await contextFor(env, actor)
  return all<LimbleJob>(env, `SELECT j.id,j.state,j.checkpoint,j.total,j.mapping_version,json_extract(q.reviewed_json,'$.filename') AS filename
    FROM ik_jobs j LEFT JOIN gk_import_quality q ON q.job_id=j.id WHERE j.destination=? AND j.namespace=? AND j.principal_id=?
    ORDER BY j.rowid DESC`, destination, namespace, context.authorization.principalId)
}

export async function limbleOriginal(env: Bindings, actor: Actor, id: string) {
  const { context } = await jobContext(env, actor, id)
  const [original] = await readD1ImportOriginals(id, context)
  insist(original?.original.status === 'retained', 'import_original_unavailable', 404)
  return new Response(Uint8Array.from(atob(original.original.base64), character => character.charCodeAt(0)), { headers: {
    'content-type': 'application/octet-stream',
    'content-disposition': `attachment; filename="${/\.xlsx$/i.test(original.name) ? 'limble-asset-list.xlsx' : 'limble-asset-list.csv'}"`,
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  } })
}
