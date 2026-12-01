import { Buffer } from 'node:buffer'
import type { Bindings } from '../../auth.server'
import { applyD1ImportBatches, canonicalJson, createD1ImportJob, planD1Import, resumeD1Import, sha256, undoD1Import, type D1ImportContext, type Json, type SourceRecord } from '../../modules/import-kit/src/d1/index'
import { sourceIdentity } from '../../modules/import-kit/src/provenance/identity'
import type { ImportMapping } from '../../modules/import-kit/src/types'
import { capabilitySql, requireCapability, type Actor } from '../actor'
import { codeList, matchCode } from '../codes'
import { all, commit, GasketError, guard, insist, now, one, stmt } from '../core'
import { Input } from '../input'
import { columns, readCsv } from './csv'
import { undoBlockers } from './maintainx'
import { assetCustomMapping } from './maintainx-custom'
import { gasketTargets } from './target'

const destination = 'fiix-register'
const namespace = 'fiix'
const mappingVersion = 'fiix-assets-1'
const maxBytes = 4_000_000

function importContext(env: Bindings, actor: Actor): D1ImportContext {
  const targets = gasketTargets(actor.id)
  return {
    destination, namespace, mappingVersion,
    authorization: { principalId: 'role:import', predicate: () => capabilitySql(actor.sessionId, 'import.run') },
    storage: { database: env.DB as never, targets: {
      ...targets,
      write(row) {
        return [{
          sql: `INSERT INTO gk_guard(code,ok) SELECT 'asset_tag_taken', NOT EXISTS(SELECT 1 FROM gk_assets WHERE tag = ? COLLATE NOCASE)`,
          params: [(row.value as Record<string, Json>).tag],
        }, ...targets.write(row), { sql: 'DELETE FROM gk_guard' }]
      },
    } },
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

async function build(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'import.run')
  const fallback = input.text('defaultLocation', { optional: true, max: 160 })
  const { filename, bytes } = await fiixFile(input)
  const [header = [], ...rows] = readCsv(bytes, filename, { keepBlankRows: true }).rows
  const read = columns(header)
  const names = header.map(name => name.toLowerCase().replace(/[^a-z0-9]/g, ''))
  insist(names.every(Boolean) && new Set(names).size === names.length, 'fiix_asset_csv_has_duplicate_or_empty_columns')
  insist((read.has('Code') || read.has('Asset Code')) && (read.has('Name') || read.has('Asset Name')), 'fiix_asset_csv_requires_code_and_name_columns')

  const criticality = matchCode(await codeList(env), 'criticality', 'normal')
  insist(criticality, 'fiix_import_requires_an_active_normal_criticality', 409)
  const custom = await assetCustomMapping(env, Input.of({}), header)
  const existing = await all<{ id: string; tag: string }>(env, 'SELECT id,tag FROM gk_assets')
  const tags = new Map(existing.map(row => [row.tag.toLowerCase(), row.id]))
  const claims = await all<{ identity: string; source_hash: string; effects_hash: string }>(env, `SELECT s.identity,s.source_hash,s.effects_hash FROM ik_sources s
    JOIN ik_jobs j ON j.id=s.job_id WHERE j.destination=? AND j.namespace=? AND j.mapping_version=?`, destination, namespace, mappingVersion)
  const claimed = new Map(claims.map(row => [row.identity, row]))
  const firstRun = await one<{ completed_by: string }>(env, 'SELECT completed_by FROM oa_first_run WHERE singleton=1')
  insist(firstRun, 'installation_setup_required', 409)
  const base64 = Buffer.from(bytes).toString('base64'), hash = sha256(bytes)
  const seen = new Map<string, number>()
  const records: SourceRecord[] = [], mappings = new Map<string, ReturnType<ImportMapping['map']>>()
  const rejected: { location: string; reason: string }[] = []
  const accepted: { row: number; tag: string; name: string; location: string; unchanged: boolean }[] = []
  const attention = new Map<string, FiixAttention>()
  function flag(field: string, reason: string) {
    const key = JSON.stringify([field, reason])
    const item = attention.get(key) ?? { field, rows: 0, reason }
    item.rows++
    attention.set(key, item)
  }
  const columnByName = new Map(names.map((name, index) => [name, header[index]]))

  for (const [index, cells] of rows.entries()) {
    if (cells.every(cell => !cell.trim())) continue
    const row = index + 2
    const mapped = new Set<string>()
    const get = (name: string) => {
      const value = read.get(cells, name)
      if (value) mapped.add(columnByName.get(name.toLowerCase().replace(/[^a-z0-9]/g, ''))!)
      return value
    }
    const tag = get('Code') || get('Asset Code'), code = tag.toLowerCase()
    const name = get('Name') || get('Asset Name')
    const location = get('Location') || get('Location Code') || fallback
    const serial = get('Serial Number') || null, category = get('Category') || null
    const notes = [get('Description') || get('Asset Description'), ...[
      ['Make', get('Make')], ['Model', get('Model')], ['Fiix asset status', get('Asset Status')],
      ['Fiix date ordered', get('Date Ordered')], ['Fiix date received', get('Date Received')],
      ['Fiix date of expiry', get('Date of Expiry')],
    ].filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`)].filter(Boolean).join('\n') || null
    const payload = Object.fromEntries(header.map((column, position) => [column, cells[position] ?? '']))
    const payloadHash = sha256(canonicalJson(payload))
    let sourceId = `asset:${code}`
    const targetId = sha256(`gasket:fiix:asset:${code}`), priorRow = seen.get(code)
    if (code && !priorRow) seen.set(code, row)
    try {
      insist(cells.length === header.length, 'Column count differs from the header')
      insist(tag && tag.length <= 60, 'Code is required and must fit a Gasket tag (60 characters)')
      insist(!priorRow, `Duplicate Fiix code from row ${priorRow}`)
      insist(name && name.length <= 160, 'Name is required and must be at most 160 characters')
      insist(location && location.length <= 160, 'Location is missing or exceeds 160 characters. Set a default for blank locations or correct the export.')
      insist((serial?.length ?? 0) <= 120 && (category?.length ?? 0) <= 80 && (notes?.length ?? 0) <= 2000, 'Serial number, category or notes exceed Gasket field limits')
      insist(!tags.has(code) || tags.get(code) === targetId, `Asset tag ${tag} is already used in Gasket`)
      const customValues = custom.values(payload, category)
      const effect = { targetKind: 'asset', targetId, value: { tag, name, location, serial, category, notes, custodian: null, criticality: criticality.key, ...(Object.keys(customValues).length ? { customValues } : {}) } }
      const claim = claimed.get(sourceIdentity(destination, namespace, 'asset', sourceId))
      insist(!claim || (claim.source_hash === payloadHash && claim.effects_hash === sha256(canonicalJson([effect]))), 'This Fiix code was already imported with different values. Update the asset in Gasket.')
      mappings.set(sourceId, { effects: [effect] })
      accepted.push({ row, tag, name, location, unchanged: Boolean(claim) })
      for (const { column, fieldId } of custom.preview.columns) if (Object.hasOwn(customValues, fieldId)) mapped.add(column)
      for (const column of header) {
        if (!mapped.has(column) && payload[column].trim()) flag(column, 'Kept in the original CSV only. No Gasket field or relationship will be created.')
      }
      if (location === fallback && !read.get(cells, 'Location') && !read.get(cells, 'Location Code')) {
        flag('Location', 'Blank in Fiix. Gasket will use the default location entered above.')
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
  return { context, plan, preview: { fingerprint, sourceSha256: hash, accepted, rejected, attention: [...attention.values()], carry: { assets_b64: base64, assets_name: filename, defaultLocation: fallback } } }
}

export async function previewFiix(env: Bindings, actor: Actor, input: Input) {
  return (await build(env, actor, input)).preview
}

export async function applyFiix(env: Bindings, actor: Actor, input: Input) {
  const { context, plan, preview } = await build(env, actor, input)
  const reviewed = input.text('fingerprint', { max: 100 })
  insist(reviewed === preview.fingerprint, 'reviewed_fingerprint_changed', 409)
  insist(preview.accepted.length, 'fiix_import_has_no_accepted_rows')
  const undone = (await one<{ n: number }>(env, "SELECT COUNT(*) AS n FROM ik_jobs WHERE destination=? AND fingerprint=? AND state IN ('undone','rolled_back')", destination, plan.fingerprint))!.n
  const reviewedContext = { ...context, reviewedFingerprint: plan.fingerprint, ...(undone ? { operationKey: `${plan.fingerprint}:${undone}` } : {}) }
  const job = await createD1ImportJob(plan, reviewedContext)
  const proof = capabilitySql(actor.sessionId, 'import.run')
  await commit(env, [
    guard(env, 'forbidden', proof.sql, ...proof.params),
    stmt(env, 'INSERT OR IGNORE INTO gk_import_quality(job_id,reviewed_json,recorded_at) VALUES (?,?,?)', job.id,
      JSON.stringify({ filename: preview.carry.assets_name, fingerprint: reviewed, sourceSha256: preview.sourceSha256, rejected: preview.rejected, attention: preview.attention, gaps: [FIIX_SCOPE] }), now()),
    stmt(env, `INSERT INTO gk_audit(at,actor,role,action,subject,detail) SELECT ?,?,
      (SELECT CASE WHEN o.role='owner' THEN 'owner' ELSE m.role END FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id WHERE m.id=?),
      'import.apply',?,? WHERE changes()=1`, now(), actor.id, actor.id, job.id, JSON.stringify({ kit: namespace, fingerprint: reviewed, counts: plan.counts })),
  ], [])
  const result = await applyD1ImportBatches(job.id, reviewedContext)
  return { job: job.id, state: result.state }
}

export async function fiixJobs(env: Bindings, actor: Actor) {
  requireCapability(actor, 'import.run')
  const jobs = await all<{ id: string; state: string; checkpoint: number; total: number; filename: string }>(env, `SELECT j.id,j.state,j.checkpoint,j.total,json_extract(q.reviewed_json,'$.filename') AS filename
    FROM ik_jobs j JOIN gk_import_quality q ON q.job_id=j.id
    WHERE j.destination=? AND j.namespace=? AND j.mapping_version=? ORDER BY q.recorded_at DESC,j.rowid DESC`, destination, namespace, mappingVersion)
  return { jobs }
}

export async function fiixAction(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'import.run')
  const job = input.text('job', { max: 100 }), action = input.text('action', { max: 10 })
  insist(action === 'resume' || action === 'undo', 'invalid_action')
  insist(await one(env, 'SELECT 1 FROM ik_jobs WHERE id=? AND destination=? AND namespace=? AND mapping_version=?', job, destination, namespace, mappingVersion), 'import_job_not_found', 404)
  const context = importContext(env, actor)
  if (action === 'resume') return { job, state: (await resumeD1Import(job, context)).state }
  const blockers = await undoBlockers(env, job)
  insist(!blockers.length, 'undo_blocked', 409, { blockers })
  const result = await undoD1Import(job, context)
  if (result.state === 'undone') await commit(env, [], { actor: actor.id, action: 'import.undo', subject: job, detail: { kit: namespace, state: result.state } })
  return { job, state: result.state }
}
