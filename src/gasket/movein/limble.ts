import { Buffer } from 'node:buffer'
import type { Bindings } from '../../auth.server'
import {
  applyD1ImportBatches, canonicalJson, createD1ImportJob, planD1Import, resumeD1Import, sha256, undoD1Import,
  type D1ImportContext, type Json, type SourceRecord, type TargetEffect,
} from '../../modules/import-kit/src/d1/index'
import { capabilitySql, requireCapability, type Actor } from '../actor'
import { all, commit, GasketError, insist, now, one, stmt } from '../core'
import { Input } from '../input'
import { codeList, matchCode } from '../codes'
import { assetCustomMapping } from './maintainx-custom'
import { readSpreadsheet } from './spreadsheet'
import { gasketTargets } from './target'

const namespace = 'limble', destination = 'limble-register', mappingVersion = 'limble-assets-1'
const MAX_BYTES = 10_000_000
const ID_COLUMN = 'Asset To Update (AssetID or Asset Name)'

async function contextFor(env: Bindings, actor: Actor): Promise<D1ImportContext> {
  requireCapability(actor, 'import.run')
  // The installation owner ID survives exports and restores. Use it to bind the
  // reviewed fingerprint to this company, while letting its leads share jobs.
  const owner = await one<{ id: string }>(env, "SELECT id FROM oa_operators WHERE role='owner' ORDER BY created_at, id LIMIT 1")
  insist(owner, 'installation_owner_missing', 409)
  const targets = gasketTargets(actor.id)
  return {
    destination, namespace, mappingVersion, batchSize: 20, maxBatches: 3,
    authorization: { principalId: `role:import:${owner.id}`, predicate: () => capabilitySql(actor.sessionId, 'import.run') },
    storage: { database: env.DB as never, targets: {
      ...targets,
      async read(db, dest, kind, id) {
        const asset = await targets.read(db, dest, kind, id)
        if (!asset) return
        const row = await db.prepare('SELECT model FROM gk_assets WHERE id=?').bind(id).first<{ model: string | null }>()
        return { ...asset, value: { ...asset.value as Record<string, Json>, model: row?.model ?? null } }
      },
      matches(row, dest, kind, id) {
        const base = targets.matches(row, dest, kind, id)
        if (!row) return base
        return { sql: `(${base.sql}) AND EXISTS(SELECT 1 FROM gk_assets WHERE id=? AND model IS ?)`,
          params: [...base.params ?? [], id, (row.value as Record<string, Json>).model] }
      },
      write(row) {
        return [...targets.write(row), { sql: 'UPDATE gk_assets SET model=? WHERE id=?',
          params: [(row.value as Record<string, Json>).model, row.targetId] }]
      },
    } },
  }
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
  const [sheet] = sheets
  insist(sheets.length === 1, 'Use the Limble asset list with one worksheet')
  const [header = [], ...rows] = sheet.rows
  const namedColumns = header.map(name => name.trim().toLowerCase()).filter(Boolean)
  insist(namedColumns.length === new Set(namedColumns).size, 'The Limble asset list has duplicate column names')
  const columns = new Map(header.map((name, index) => [name.trim().toLowerCase(), index]))
  const column = (name: string) => columns.get(name.toLowerCase())
  const idColumn = column(ID_COLUMN) ?? column('Asset ID')
  insist(idColumn !== undefined && column('Asset Name') !== undefined, `Expected “${ID_COLUMN}” and “Asset Name” from the Limble asset list`)
  const hash = sha256(file.bytes), base64 = Buffer.from(file.bytes).toString('base64')
  const custom = await assetCustomMapping(env, Input.of({}), header.filter(name => name.trim()))
  const criticality = matchCode(await codeList(env), 'criticality', 'normal')
  const existing = await all<{ id: string; tag: string }>(env, 'SELECT id, tag FROM gk_assets')
  const tags = new Map(existing.map(asset => [asset.tag.toLowerCase(), asset.id]))
  const ids = new Set(existing.map(asset => asset.id))
  const claimed = new Map((await all<{ target_id: string; record_json: string }>(env,
    "SELECT target_id,record_json FROM ik_provenance WHERE destination=? AND target_kind='asset' AND reversed=0", destination))
    .map(row => [row.target_id, JSON.parse(row.record_json) as { artifactHash: string; valueHash: string }]))
  const seen = new Set<string>(), records: SourceRecord[] = []
  const outcomes = new Map<string, { effects: TargetEffect[]; rejection?: string }>()
  const accepted: { row: number; tag: string; name: string; location: string; alreadyImported: boolean }[] = []
  const rejected: { row: number; reason: string }[] = []

  for (const [index, cells] of rows.entries()) {
    const row = index + 2, id = cells[idColumn]?.trim() ?? ''
    const get = (name: string) => cells[column(name) ?? -1]?.trim() ?? ''
    const payload = Object.fromEntries(cells.map((cell, i) => [header[i] || `Column ${i + 1}`, cell]))
    const targetId = sha256(`gasket:limble:asset:${id}`), tag = `LIM-${id}`
    const name = get('Asset Name'), location = get('Location') || defaultLocation
    const prior = claimed.get(targetId)
    let sourceId = `asset:${id}`, effects: TargetEffect[] = [], rejection: string | undefined
    try {
      insist(/^\d{1,56}$/.test(id) && /[1-9]/.test(id), 'A numeric Limble asset ID is required')
      insist(!seen.has(id), `Duplicate Limble asset ID ${id}`)
      seen.add(id)
      insist(!cells.slice(header.length).some(cell => cell.trim()), 'Row has values beyond its column headings')
      if (prior && prior.artifactHash !== hash) {
        // A newer export can add missing assets. Existing assets stay in the register as edited there.
        sourceId = `row:${hash}:${row}:already-imported`
      } else {
        insist(name && name.length <= 160, 'Asset Name is required and must be at most 160 characters')
        insist(location && location.length <= 160, 'Enter a default location for rows without a Location')
        insist(!tags.has(tag.toLowerCase()) || tags.get(tag.toLowerCase()) === targetId, `Asset tag ${tag} is already in use`)
        insist(!ids.has(targetId) || prior, `Asset ID ${id} is already in use`)
        insist(criticality, 'An active Normal criticality is required in Gasket')
        const serial = get('Serial Number') || null, model = get('Model') || null, category = get('Category') || null
        insist((serial?.length ?? 0) <= 120 && (model?.length ?? 0) <= 120 && (category?.length ?? 0) <= 80, 'Serial Number, Model or Category exceeds Gasket’s field limit')
        const parent = get('Parent Asset ID'), make = get('Make'), status = get('Up/Down')
        const notes = [
          get('Description'), make && `Limble make: ${make}`,
          parent && parent !== '0' ? `Limble parent asset ID: ${parent}` : '',
          status && `Limble Up/Down: ${status}`,
          ...['Purchase Date', 'Installation Date', 'Warranty Expiration'].flatMap(field => get(field) ? [`Limble ${field}: ${get(field)}`] : []),
        ].filter(Boolean).join('\n')
        insist(notes.length <= 2000, 'Combined asset notes exceed 2,000 characters')
        const customValues = custom.values(payload, category)
        const value = { tag, name, location, serial, model, category, custodian: null, criticality: criticality.key,
          notes: notes || null, ...(Object.keys(customValues).length ? { customValues } : {}) }
        if (prior && prior.valueHash !== sha256(canonicalJson(value))) sourceId = `row:${hash}:${row}:already-imported`
        else effects = [{ targetKind: 'asset', targetId, value }]
      }
      accepted.push({ row, tag, name, location, alreadyImported: Boolean(prior) })
    } catch (error) {
      if (!(error instanceof GasketError)) throw error
      rejection = error.code
      sourceId = `row:${hash}:${row}:rejected`
      rejected.push({ row, reason: rejection })
    }
    outcomes.set(sourceId, { effects, ...(rejection ? { rejection } : {}) })
    records.push({ namespace, kind: 'asset', sourceId, payload, payloadHash: sha256(canonicalJson(payload)), artifactHash: hash,
      location: { artifact: file.filename, pointer: sheet.name, row } })
  }
  const plan = await planD1Import({
    artifacts: [{ name: file.filename, sha256: hash, size: file.bytes.length, original: { status: 'available', base64 } }],
    records, diagnostics: [],
  }, { version: mappingVersion, map: source => outcomes.get(source.sourceId)! }, context)
  return { plan, context, preview: { fingerprint: plan.fingerprint, accepted, rejected,
    carry: { export_b64: base64, export_name: file.filename, defaultLocation } } }
}

export async function previewLimble(env: Bindings, actor: Actor, input: Input) {
  return (await build(env, actor, input)).preview
}

export async function applyLimble(env: Bindings, actor: Actor, input: Input) {
  const { plan, context, preview } = await build(env, actor, input)
  const reviewed = input.text('fingerprint', { max: 100 })
  insist(plan.fingerprint === reviewed, 'reviewed_fingerprint_changed', 409)
  insist(preview.accepted.length, 'No Limble assets are ready to apply')
  const undone = (await one<{ n: number }>(env, "SELECT COUNT(*) AS n FROM ik_jobs WHERE destination=? AND fingerprint=? AND state IN ('undone','rolled_back')", destination, reviewed))!.n
  const reviewedContext = { ...context, reviewedFingerprint: reviewed, ...(undone ? { operationKey: `${reviewed}:${undone}` } : {}) }
  const job = await createD1ImportJob(plan, reviewedContext)
  await commit(env, [stmt(env, 'INSERT OR IGNORE INTO gk_import_quality(job_id,reviewed_json,recorded_at) VALUES(?,?,?)',
    job.id, JSON.stringify({ fingerprint: reviewed, filename: preview.carry.export_name, rejected: preview.rejected }), now())], [])
  const result = await applyD1ImportBatches(job.id, reviewedContext)
  if (!await one(env, "SELECT 1 FROM gk_audit WHERE action='import.apply' AND subject=?", job.id)) {
    await commit(env, [], { actor: actor.id, action: 'import.apply', subject: job.id, detail: { kit: namespace, fingerprint: reviewed, counts: plan.counts } })
  }
  return { job: job.id, state: result.state }
}

export async function limbleAction(env: Bindings, actor: Actor, input: Input) {
  const context = await contextFor(env, actor)
  const job = input.text('job', { max: 100 }), action = input.text('action', { max: 10 })
  insist(action === 'resume' || action === 'undo', 'invalid_action')
  insist(await one(env, 'SELECT 1 FROM ik_jobs WHERE id=? AND destination=? AND principal_id=?', job, destination, context.authorization.principalId), 'import_job_not_found', 404)
  const result = await (action === 'resume' ? resumeD1Import(job, context) : undoD1Import(job, context))
  return { job, state: result.state }
}

export async function limbleJobs(env: Bindings, actor: Actor) {
  const context = await contextFor(env, actor)
  return all(env, `SELECT j.id,j.state,j.checkpoint,j.total,json_extract(q.reviewed_json,'$.filename') AS filename
    FROM ik_jobs j JOIN gk_import_quality q ON q.job_id=j.id WHERE j.destination=? AND j.principal_id=?
    ORDER BY q.recorded_at DESC,j.rowid DESC`, destination, context.authorization.principalId)
}
