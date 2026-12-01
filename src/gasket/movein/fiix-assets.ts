import { Buffer } from 'node:buffer'
import type { Bindings } from '../../auth.server'
import { applyD1ImportBatches, canonicalJson, createD1ImportJob, planD1Import, readD1ImportJob, readD1ImportOriginals, rollbackD1Import, sha256, undoD1Import, type D1ImportContext, type Json, type SourceRecord } from '../../modules/import-kit/src/d1/index'
import { sourceIdentity } from '../../modules/import-kit/src/provenance/identity'
import type { ImportMapping } from '../../modules/import-kit/src/types'
import { capabilitySql, requireCapability, type Actor } from '../actor'
import { codeList, matchCode } from '../codes'
import { all, commit, GasketError, guard, insist, now, one, stmt } from '../core'
import { holds, LEVELS, type Level } from '../hierarchy'
import { Input } from '../input'
import { columnKey, columns, readCsv } from './csv'
import { fiixTargets, orderFiixRows } from './fiix-hierarchy'
import { assetCustomMapping } from './maintainx-custom'
import { ASSET_DEPENDENTS } from './target'

const destination = 'fiix-register'
const namespace = 'fiix'
const mappingVersion = 'fiix-assets-1'
const maxBytes = 4_000_000

function importContext(env: Bindings, actor: Actor): D1ImportContext {
  return {
    destination, namespace, mappingVersion,
    authorization: { principalId: 'role:import', predicate: () => capabilitySql(actor.sessionId, 'import.run') },
    storage: { database: env.DB as never, targets: fiixTargets(actor.id) },
    batchSize: 20, maxBatches: 3,
  }
}

async function fiixFile(input: Input) {
  if (!input.has('assets_b64')) return (await input.file('assets', { maxBytes }))!
  const base64 = input.text('assets_b64', { max: Math.ceil(maxBytes / 3) * 4 })
  const bytes = Buffer.from(base64, 'base64')
  insist(bytes.toString('base64') === base64, 'invalid_base64')
  insist(bytes.length > 0 && bytes.length <= maxBytes, 'file_size')
  return { filename: input.text('assets_name', { max: 200 }), bytes }
}

export const FIIX_SCOPE = 'Fiix codes become asset tags. Description, make, model, source status and purchasing dates are kept in notes when present. The original CSV stays in the private journal. Work, schedules, stock and attachments require separate migration.'

export type FiixAttention = { field: string; rows: number; reason: string }
type FiixIssue = { location: string; reason: string }
type FiixReview = { rejected: FiixIssue[]; attention?: FiixAttention[] }
type AssetPlacement = { id: string; tag: string; level: Level; location: string; retired_at: number | null }
const codeOf = (value: string) => value.toLowerCase()

async function build(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'import.run')
  const fallback = input.text('defaultLocation', { optional: true, max: 160 })
  const { filename, bytes } = await fiixFile(input)
  const table = readCsv(bytes, filename)
  const [header = [], ...rows] = table.rows
  const read = columns(header)
  const names = header.map(columnKey)
  insist(names.every(Boolean) && new Set(names).size === names.length, 'fiix_asset_csv_has_duplicate_or_empty_columns')
  insist((read.has('Code') || read.has('Asset Code')) && (read.has('Name') || read.has('Asset Name')), 'fiix_asset_csv_requires_code_and_name_columns')

  const criticality = matchCode(await codeList(env), 'criticality', 'normal')
  insist(criticality, 'fiix_import_requires_an_active_normal_criticality', 409)
  const custom = await assetCustomMapping(env, Input.of({}), header)
  const existing = await all<AssetPlacement>(env, 'SELECT id,tag,level,location,retired_at FROM gk_assets')
  const tags = new Map(existing.map(row => [codeOf(row.tag), row]))
  const claims = await all<{ identity: string; source_hash: string; effects_hash: string }>(env, `SELECT s.identity,s.source_hash,s.effects_hash FROM ik_sources s
    JOIN ik_jobs j ON j.id=s.job_id WHERE j.destination=? AND j.namespace=? AND j.mapping_version=?`, destination, namespace, mappingVersion)
  const claimed = new Map(claims.map(row => [row.identity, row]))
  const firstRun = await one<{ completed_by: string }>(env, 'SELECT completed_by FROM oa_first_run WHERE singleton=1')
  insist(firstRun, 'installation_setup_required', 409)
  const base64 = Buffer.from(bytes).toString('base64'), hash = sha256(bytes)
  const inputRows = rows.map((cells, index) => ({
    row: table.rowNumbers![index + 1], cells, code: codeOf(read.get(cells, 'Code') || read.get(cells, 'Asset Code')),
  }))
  const firstByCode = new Map<string, number>()
  for (const { code, row } of inputRows) if (code && !firstByCode.has(code)) firstByCode.set(code, row)
  const { ordered, cyclic } = orderFiixRows(inputRows.map(row => {
    const explicit = read.get(row.cells, 'Parent Code') || read.get(row.cells, 'Parent Asset Code') || read.get(row.cells, 'Parent')
    const locationCode = codeOf(read.get(row.cells, 'Location Code'))
    const parentCode = explicit ? codeOf(explicit) : firstByCode.has(locationCode) || tags.has(locationCode) ? locationCode : ''
    return { ...row, parentCode }
  }), firstByCode)
  const placed = new Map<string, AssetPlacement>()
  const records: SourceRecord[] = [], mappings = new Map<string, ReturnType<ImportMapping['map']>>()
  const rejected: FiixIssue[] = []
  const accepted: { row: number; tag: string; name: string; location: string; parentTag?: string; unchanged: boolean }[] = []
  const attention = new Map<string, FiixAttention>()
  function flag(field: string, reason: string) {
    const key = JSON.stringify([field, reason])
    const item = attention.get(key) ?? { field, rows: 0, reason }
    item.rows++
    attention.set(key, item)
  }
  const columnByName = new Map(names.map((name, index) => [name, header[index]]))

  for (const { row, cells, code, parentCode } of ordered) {
    const mapped = new Set<string>()
    const get = (name: string) => {
      const value = read.get(cells, name)
      if (value) mapped.add(columnByName.get(columnKey(name))!)
      return value
    }
    const tag = get('Code') || get('Asset Code')
    const name = get('Name') || get('Asset Name')
    const sourceLocation = get('Location')
    const parentField = get('Parent Code') || get('Parent Asset Code') || get('Parent')
    const locationCode = parentField || (!parentCode && sourceLocation) ? '' : get('Location Code')
    const parent = parentCode ? placed.get(parentCode) ?? (!firstByCode.has(parentCode) ? tags.get(parentCode) : undefined) : undefined
    const location = sourceLocation || (parentCode ? parent?.location : locationCode) || fallback
    const suppliedLevel = get('Level')?.toLowerCase() as Level
    const level: Level = suppliedLevel || (parent && !holds(parent.level, 'machine') ? 'component' : 'machine')
    const serial = get('Serial Number') || null, category = get('Category') || null
    const notes = [get('Description') || get('Asset Description'), ...[
      ['Make', get('Make')], ['Model', get('Model')], ['Fiix asset status', get('Asset Status')],
      ['Fiix date ordered', get('Date Ordered')], ['Fiix date received', get('Date Received')],
      ['Fiix date of expiry', get('Date of Expiry')],
    ].filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`)].filter(Boolean).join('\n') || null
    const payload = Object.fromEntries(header.map((column, position) => [column, cells[position] ?? '']))
    const payloadHash = sha256(canonicalJson(payload))
    let sourceId = `asset:${code}`
    const targetId = sha256(`gasket:fiix:asset:${code}`), priorRow = firstByCode.get(code)
    try {
      insist(cells.length === header.length, 'Column count differs from the header')
      insist(tag && tag.length <= 60, 'Code is required and must fit a Gasket tag (60 characters)')
      insist(priorRow === row, `Duplicate Fiix code from row ${priorRow}`)
      insist(name && name.length <= 160, 'Name is required and must be at most 160 characters')
      insist(!cyclic.has(row), 'Fiix parent codes form or lead to a hierarchy cycle')
      insist(!parentCode || (parent && !parent.retired_at), `Parent code ${parentField || locationCode} is missing, rejected or retired`)
      insist(LEVELS.includes(level), 'Level must be building, line, machine or component')
      insist(!parent || holds(parent.level, level), `A ${parent?.level} parent cannot hold a ${level}`)
      insist(location && location.length <= 160, 'Location is missing or exceeds 160 characters. Set a default for blank locations or correct the export.')
      insist((serial?.length ?? 0) <= 120 && (category?.length ?? 0) <= 80 && (notes?.length ?? 0) <= 2000, 'Serial number, category or notes exceed Gasket field limits')
      insist(!tags.has(code) || tags.get(code)!.id === targetId, `Asset tag ${tag} is already used in Gasket`)
      const customValues = custom.values(payload, category)
      const placement: Record<string, Json> = parent || level !== 'machine' ? { parent: parent?.id ?? null, level } : {}
      const effect = { targetKind: 'asset', targetId, value: {
        tag, name, location, serial, category, notes, custodian: null, criticality: criticality.key,
        ...placement, ...(Object.keys(customValues).length ? { customValues } : {}),
      } }
      const claim = claimed.get(sourceIdentity(destination, namespace, 'asset', sourceId))
      insist(!claim || (claim.source_hash === payloadHash && claim.effects_hash === sha256(canonicalJson([effect]))), 'This Fiix code was already imported with different values. Update the asset in Gasket.')
      mappings.set(sourceId, { effects: [effect] })
      placed.set(code, { id: targetId, tag, location, level, retired_at: tags.get(code)?.retired_at ?? null })
      accepted.push({ row, tag, name, location, ...(parent ? { parentTag: parent.tag } : {}), unchanged: Boolean(claim) })
      for (const { column, fieldId } of custom.preview.columns) if (Object.hasOwn(customValues, fieldId)) mapped.add(column)
      for (const column of header) {
        if (!mapped.has(column) && payload[column].trim()) flag(column, 'Kept in the original CSV only. No Gasket field or relationship will be created.')
      }
      if (!sourceLocation && !parent && !locationCode) {
        flag('Location', 'Blank in Fiix. Gasket will use the default location entered above.')
      }
      if (sourceLocation && !parent) {
        flag('Location', 'Used as location text. Hierarchy needs a parent code.')
      }
      if (locationCode && !parentCode && !sourceLocation) {
        flag('Location Code', 'Used as a location label because it does not match an asset tag in this import or in Gasket.')
      }
      if (read.get(cells, 'Asset Status')) {
        flag('Asset Status', 'Kept in notes. Verify equipment state in Gasket before scheduling work.')
      }
    } catch (error) {
      if (!(error instanceof GasketError)) throw error
      // A rejected row must never claim the identity of a corrected asset.
      sourceId = `rejected:${hash}:${row}:${sha256(error.code)}`
      mappings.set(sourceId, { effects: [], rejection: error.code })
      rejected.push({ location: `${filename} row ${row}`, reason: error.code })
    }
    records.push({ namespace, kind: 'asset', sourceId, payload, payloadHash, artifactHash: hash, location: { artifact: filename, row } })
  }
  insist(records.length, 'fiix_asset_csv_has_no_data_rows')

  const context = importContext(env, actor)
  const plan = await planD1Import({ records, diagnostics: [], artifacts: [{ name: filename, sha256: hash, size: bytes.length, original: { status: 'available', base64 } }] }, {
    version: mappingVersion, map: source => mappings.get(source.sourceId)!,
  }, context)
  // A review can be handed between authorized Gasket operators, within this installation.
  const fingerprint = sha256(canonicalJson([firstRun.completed_by, plan.fingerprint]))
  accepted.sort((a, b) => a.row - b.row)
  return { context, plan, preview: { fingerprint, sourceSha256: hash, accepted, rejected, attention: [...attention.values()], carry: { assets_b64: base64, assets_name: filename, defaultLocation: fallback } } }
}

export async function previewFiix(env: Bindings, actor: Actor, input: Input) {
  return (await build(env, actor, input)).preview
}

async function runApply(context: D1ImportContext, job: string, checkpoint: number) {
  try {
    return { job, state: (await applyD1ImportBatches(job, context)).state }
  } catch (error) {
    if (!(error instanceof Error) || !/IMPORT_ATOMIC_GUARD|TARGET_REVISION_CONFLICT|gasket_guard_failed|UNIQUE constraint failed/.test(error.message)) throw error
    const latest = await readD1ImportJob(job, context)
    if (latest.state === 'completed' || (latest.state === 'applying' && latest.checkpoint > checkpoint)) return { job, state: latest.state }
    throw new GasketError('fiix_destination_changed', 409)
  }
}

export async function applyFiix(env: Bindings, actor: Actor, input: Input) {
  const { context, plan, preview } = await build(env, actor, input)
  const reviewed = input.text('fingerprint', { max: 100 })
  insist(reviewed === preview.fingerprint, 'reviewed_fingerprint_changed', 409)
  insist(preview.accepted.length, 'fiix_import_has_no_accepted_rows')
  const undone = (await one<{ n: number }>(env, "SELECT COUNT(*) AS n FROM ik_jobs WHERE destination=? AND fingerprint=? AND state IN ('undone','rolled_back')", destination, plan.fingerprint))!.n
  const operationKey = undone ? `${plan.fingerprint}:${undone}` : plan.fingerprint
  const reviewedContext = { ...context, reviewedFingerprint: plan.fingerprint, operationKey }
  let job
  try {
    job = await createD1ImportJob(plan, reviewedContext)
  } catch (error) {
    if (!(error instanceof Error) || !/UNIQUE constraint failed: ik_jobs|IMPORT_ATOMIC_GUARD/.test(error.message)) throw error
    const concurrent = await one<{ id: string }>(env, 'SELECT id FROM ik_jobs WHERE destination=? AND principal_id=? AND operation_key=?',
      destination, context.authorization.principalId, operationKey)
    if (!concurrent) throw error
    job = await readD1ImportJob(concurrent.id, reviewedContext)
  }
  const proof = capabilitySql(actor.sessionId, 'import.run')
  await commit(env, [
    guard(env, 'forbidden', proof.sql, ...proof.params),
    stmt(env, 'INSERT OR IGNORE INTO gk_import_quality(job_id,reviewed_json,recorded_at) VALUES (?,?,?)', job.id,
      JSON.stringify({ filename: preview.carry.assets_name, fingerprint: reviewed, sourceSha256: preview.sourceSha256, rejected: preview.rejected, attention: preview.attention, gaps: [FIIX_SCOPE] }), now()),
    stmt(env, `INSERT INTO gk_audit(at,actor,role,action,subject,detail) SELECT ?,?,
      (SELECT CASE WHEN o.role='owner' THEN 'owner' ELSE m.role END FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id WHERE m.id=?),
      'import.apply',?,? WHERE changes()=1`, now(), actor.id, actor.id, job.id, JSON.stringify({ kit: namespace, fingerprint: reviewed, counts: plan.counts })),
  ], [])
  return runApply(reviewedContext, job.id, job.checkpoint)
}

export async function fiixJobs(env: Bindings, actor: Actor) {
  requireCapability(actor, 'import.run')
  const jobs = await all<{ id: string; state: string; checkpoint: number; total: number; filename: string; reviewed: number }>(env, `SELECT j.id,j.state,j.checkpoint,j.total,
    COALESCE(json_extract(q.reviewed_json,'$.filename'),o.name,'Fiix export') AS filename, q.job_id IS NOT NULL AS reviewed
    FROM ik_jobs j LEFT JOIN gk_import_quality q ON q.job_id=j.id LEFT JOIN ik_originals o ON o.job_id=j.id AND o.kind='artifact'
    WHERE j.destination=? AND j.namespace=? AND j.mapping_version=? ORDER BY q.recorded_at DESC,j.rowid DESC`, destination, namespace, mappingVersion)
  return { jobs }
}

async function fiixJob(env: Bindings, actor: Actor, id: string) {
  requireCapability(actor, 'import.run')
  const job = await one<{ state: string; checkpoint: number; reviewed: string | null; filename: string | null; sha256: string | null }>(env, `SELECT j.state,j.checkpoint,q.reviewed_json AS reviewed,o.name AS filename,o.sha256
    FROM ik_jobs j LEFT JOIN gk_import_quality q ON q.job_id=j.id LEFT JOIN ik_originals o ON o.job_id=j.id AND o.kind='artifact'
    WHERE j.id=? AND j.destination=? AND j.namespace=? AND j.mapping_version=?`, id, destination, namespace, mappingVersion)
  insist(job, 'import_job_not_found', 404)
  return job
}

export async function fiixReview(env: Bindings, actor: Actor, id: string) {
  const job = await fiixJob(env, actor, id)
  insist(job.reviewed, 'fiix_review_required', 409)
  const blockers = ['applying', 'completed', 'undoing', 'rolling_back', 'failed'].includes(job.state) ? await fiixUndoBlockers(env, id) : []
  return { filename: job.filename, sha256: job.sha256, ...JSON.parse(job.reviewed) as FiixReview, blockers }
}

export async function fiixOriginal(env: Bindings, actor: Actor, id: string) {
  const job = await fiixJob(env, actor, id)
  insist(job.reviewed, 'fiix_review_required', 409)
  const [artifact] = await readD1ImportOriginals(id, importContext(env, actor))
  insist(artifact?.original.status === 'retained', 'fiix_original_unavailable', 404)
  return new Response(new Uint8Array(Buffer.from(artifact.original.base64, 'base64')), { headers: {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': 'attachment; filename="fiix-assets.csv"',
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  } })
}

async function fiixUndoBlockers(env: Bindings, job: string) {
  return all<{ target: string; tag: string | null; reason: string }>(env, `SELECT p.target_id AS target, a.tag,
    CASE WHEN a.id IS NULL THEN 'Asset removed since move-in'
      WHEN a.revision<>1 OR a.import_revision IS NOT json_extract(p.record_json,'$.appliedRevision') THEN 'Asset edited since move-in'
      ELSE 'Later Gasket records depend on this asset' END AS reason
    FROM ik_provenance p LEFT JOIN gk_assets a ON a.id=p.target_id
    WHERE p.job_id=? AND p.reversed=0 AND (
      a.id IS NULL OR a.revision<>1 OR a.import_revision IS NOT json_extract(p.record_json,'$.appliedRevision')
      OR ${ASSET_DEPENDENTS.replaceAll('?', 'p.target_id')}>0
      OR EXISTS(SELECT 1 FROM gk_assets c WHERE c.parent_id=p.target_id AND NOT EXISTS(
        SELECT 1 FROM ik_provenance child WHERE child.job_id=p.job_id AND child.target_id=c.id AND child.reversed=0))) ORDER BY a.tag`, job)
}

async function assertUndoSafe(env: Bindings, job: string) {
  const blockers = await fiixUndoBlockers(env, job)
  insist(!blockers.length, 'undo_blocked', 409, { blockers })
}

export async function fiixAction(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'import.run')
  const job = input.text('job', { max: 100 }), action = input.text('action', { max: 10 })
  insist(action === 'resume' || action === 'undo' || action === 'rollback', 'invalid_action')
  const existing = await fiixJob(env, actor, job)
  insist(existing.reviewed, 'fiix_review_required', 409)
  const context = importContext(env, actor)
  if (action === 'resume') return runApply(context, job, existing.checkpoint)
  await assertUndoSafe(env, job)
  let result
  try {
    result = await (action === 'undo' ? undoD1Import : rollbackD1Import)(job, context)
  } catch (error) {
    // A new dependency can arrive between the preview check and the D1 batch.
    if (error instanceof Error && /FOREIGN KEY constraint failed|NATIVE_EDIT_CONFLICT/.test(error.message)) {
      await assertUndoSafe(env, job)
      throw new GasketError('undo_blocked', 409)
    }
    throw error
  }
  if (result.state === 'undone' || result.state === 'rolled_back') {
    const proof = capabilitySql(actor.sessionId, 'import.run')
    await commit(env, [
      guard(env, 'forbidden', proof.sql, ...proof.params),
      stmt(env, `INSERT INTO gk_audit(at,actor,role,action,subject,detail) SELECT ?,?,
        (SELECT CASE WHEN o.role='owner' THEN 'owner' ELSE m.role END FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id WHERE m.id=?),
        'import.undo',?,? WHERE NOT EXISTS(SELECT 1 FROM gk_audit WHERE action='import.undo' AND subject=?)`,
      now(), actor.id, actor.id, job, JSON.stringify({ kit: namespace, state: result.state }), job),
    ], [])
  }
  return { job, state: result.state }
}
