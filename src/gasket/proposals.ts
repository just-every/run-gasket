import { agentContext, agentPolicyFence } from './agent-door/context'
import { applyInterval, intervalBasis } from './intervals'
import { approveMerge, mergeProposalBasis } from './part-merge'
// Native independent decisions retain the exact proposed payload and source facts.
// The reassignment adapter also admits company-policy execution as the current
// sponsor, without inventing a human approval for autonomous or review dispositions.
import type { Bindings } from '../auth.server'
import { requireCapability, type Actor } from './actor'
import { AUDIT_INSERT, all, commit, GasketError, guard, insist, newId, now, one, sha256Hex, stmt, type Row } from './core'
import { Input } from './input'
import { countPart, partDetail, partList, requireMainCountScope } from './parts'
import { varianceValue } from './valuation'
import { createSchedule, scheduleFields } from './schedules'
import { assign, createCorrective } from './work'
import { assigneeFits } from './crew'
import { auditFence, auditRevision, followUpCase } from './agent-follow-up'
import { isDate, localNow } from './dates'
import { canonical } from '../modules/agent-door/policy/document'
import { fromMilli, meterNumber, toMilli } from './quantity'
import { assessOutcome, readOutcome } from './outcomes'
import { verifyVibrationEvidence, vibrationEvidence, vibrationManual, vibrationTrend, vibrationWatch, type VibrationEvidence } from './reliability'
import { bomOf } from './bom'
import { repairSlot } from './planning'
import { reservations } from './reservations'
import type { ChecklistItem } from './steps'

const KINDS = ['schedule', 'corrective', 'count', 'reassign', 'interval', 'merge', 'repair'] as const
type Kind = typeof KINDS[number]
const proposalTable = (kind: Kind) => kind === 'merge' ? 'gk_merge_proposals' : kind === 'repair' ? 'gk_repair_proposals' : 'gk_proposals'

const repairFields = ['finding', 'checklist', 'qualification', 'starts', 'ends', 'durationMinutes'] as const
const repairFindings = `FROM gk_findings f JOIN gk_work_orders w ON w.id=f.work_order_id
  JOIN gk_assets a ON a.id=f.asset_id AND a.retired_at IS NULL AND w.asset_id=a.id`

export async function repairPlanOptions(env: Bindings, actor: Actor, selectedFinding: string) {
  requireCapability(actor, 'proposal.prepare')
  const [findings, procedures] = await Promise.all([
    all<{ id: string; label: string }>(env, `SELECT f.id,a.tag || ' · WO-' || w.number || ' · ' || substr(f.text,1,100) AS label
      ${repairFindings} ORDER BY (f.id=?) DESC,f.recorded_at DESC,f.id LIMIT 200`, selectedFinding),
    all<{ id: string; label: string }>(env, 'SELECT id,name AS label FROM gk_checklists ORDER BY name,id'),
  ])
  return { findings, procedures }
}

async function repairBasis(env: Bindings, actor: Actor, payload: Record<string, string>) {
  const [fault, checklist, safety, stock] = await Promise.all([
    one(env, `SELECT f.id,f.text,f.severity,f.recorded_at,f.follow_up_id,f.work_order_id,
      code.label AS failure_mode,w.number AS work_number,a.id AS asset_id,a.tag,a.name,a.serial,a.model,a.revision AS asset_revision
      ${repairFindings} LEFT JOIN gk_codes code ON code.id=f.failure_mode WHERE f.id=?`, payload.finding),
    one<{ id: string; name: string; revisionId: string; revision: number; items_json: string }>(env, `SELECT c.id,c.name,r.id AS revisionId,r.number AS revision,r.items_json FROM gk_checklists c
      JOIN gk_checklist_revisions r ON r.id=(SELECT id FROM gk_checklist_revisions WHERE checklist_id=c.id ORDER BY number DESC LIMIT 1)
      WHERE c.id=?`, payload.checklist),
    one<{ id: string; revision: number; qualification: string; hazard: string; isolation: string }>(env, 'SELECT id,revision,qualification,hazard,isolation FROM gk_safety_requirements WHERE checklist_id=? ORDER BY revision DESC LIMIT 1', payload.checklist),
    partList(env, actor),
  ])
  insist(fault, 'fault_not_found', 404)
  insist(checklist, 'checklist_not_found', 404)
  const asset = { id: fault.asset_id, tag: fault.tag, name: fault.name, serial: fault.serial, model: fault.model, revision: fault.asset_revision }
  const bom = await bomOf(env, asset, stock)
  const compatible = bom?.lines.filter(line => line.fits) ?? []
  insist(bom && compatible.length, 'repair_bom_required', 409)
  const input = Input.of(payload), qualification = input.text('qualification', { max: 80 })
  const workOrder = fault.follow_up_id ?? fault.work_order_id
  const [work, workTools, held, issued] = await Promise.all([
    one<{ id: string; team: string | null; trade: string | null; status: string; qualifications: string | null }>(env,
      `SELECT w.id,w.team_id AS team,w.trade,w.status,r.qualifications FROM gk_work_orders w
      LEFT JOIN gk_work_requirements r ON r.work_order_id=w.id WHERE w.id=? AND w.asset_id=?`, workOrder, asset.id),
    all<{ name: string }>(env, 'SELECT name FROM gk_work_tools WHERE work_order_id=? ORDER BY position', workOrder),
    reservations(env, 'r.work_order_id=? AND r.released_at IS NULL', workOrder),
    all<{ part_id: string; quantity: number }>(env, `SELECT part_id,-SUM(quantity_milli) AS quantity FROM gk_stock_moves
      WHERE work_order_id=? AND kind IN ('issue','return') GROUP BY part_id`, workOrder),
  ])
  insist(work, 'work_order_not_found', 404)
  const requiredTools = [...bom.tools, ...workTools.map(tool => tool.name)]
  insist(requiredTools.length, 'repair_tools_required', 409)
  const names: string[] = [qualification, ...JSON.parse(work.qualifications ?? '[]'), ...(safety ? [safety.qualification] : [])]
  const qualifications = [...new Map(names.map(name => [name.toLowerCase(), name])).values()]
  const slot = await repairSlot(env, input, work, requiredTools, qualifications, safety?.qualification)
  insist(slot, 'repair_slot_unavailable', 409)
  // Count stock held or already issued for this work toward its own parts need.
  const ownReservations = new Map<string, number>()
  for (const row of held) ownReservations.set(row.part.id, (ownReservations.get(row.part.id) ?? 0) + toMilli(row.stillNeeded, 'quantity', { allowZero: true }))
  const issuedByPart = new Map(issued.map(row => [row.part_id, row.quantity]))
  const balance = new Map<string, number>(stock.map(part => [
    part.id, Math.max(0, Math.round(Number(part.available) * 1000) + (ownReservations.get(part.id) ?? 0)) + (issuedByPart.get(part.id) ?? 0),
  ]))
  const moves = new Map<string, number>(stock.map(part => [part.id, part.seen]))
  const available = (part: { canonicalId: string }) => balance.get(part.canonicalId) ?? 0
  const parts = compatible.map(line => {
    const quantity = toMilli(line.quantity)
    const chosen = available(line.part) >= quantity ? line.part
      : line.alternates.find(alternate => alternate.fits && available(alternate.part) >= quantity)?.part ?? line.part
    const onHand = available(chosen), short = Math.max(0, quantity - onHand)
    balance.set(chosen.canonicalId, Math.max(0, onHand - quantity))
    return { requested: line.part, chosen, quantity: line.quantity, available: fromMilli(onHand), shortage: fromMilli(short), stockSequence: moves.get(chosen.canonicalId) ?? 0 }
  })
  const purchaseLines = parts.filter(line => line.shortage !== '0').map(line => ({
    part: line.chosen.canonicalId, description: `${line.chosen.number} · ${line.chosen.name}`, quantity: line.shortage, unit: line.chosen.unit,
  }))
  const { items_json, ...procedure } = checklist
  return {
    fault: { id: fault.id, workOrder: fault.work_order_id, workNumber: fault.work_number, followUp: fault.follow_up_id, text: fault.text, severity: fault.severity, failureMode: fault.failure_mode, recordedAt: fault.recorded_at },
    asset, work, procedure: { ...procedure, steps: JSON.parse(items_json) as ChecklistItem[], safety }, bom: { revision: bom.revision }, slot, parts,
    purchaseDraft: purchaseLines.length ? { asset: asset.id, workOrder,
      reason: `Parts shortfall for repair of ${asset.tag}, based on finding on WO-${fault.work_number} and bill of materials revision ${bom.revision}.`, lines: purchaseLines } : null,
  }
}

export type RepairPlan = Awaited<ReturnType<typeof repairBasis>>

async function currentRepairBasis(env: Bindings, actor: Actor, payload: Record<string, string>) {
  try {
    return await repairBasis(env, actor, payload)
  } catch (error) {
    if (error instanceof GasketError && [404, 409].includes(error.status)) throw new GasketError('proposal_stale', 409)
    throw error
  }
}

/** The versions a proposal relies on: if any changes before approval, the proposal is stale. */
async function basisOf(env: Bindings, kind: Kind, payload: Record<string, string>, actor: Actor) {
  if (kind === 'repair') return repairBasis(env, actor, payload)
  if (kind === 'merge') return mergeProposalBasis(env, actor, Input.of(payload))
  if (kind === 'interval') return intervalBasis(env, actor, payload)
  if (kind === 'reassign') {
    const state = await followUpCase(env, actor, payload.workOrder)
    insist(['open', 'in_progress', 'returned'].includes(state.status), 'work_order_not_open', 409)
    insist(state.escalationDue, 'escalation_not_due', 409)
    const order = await one(env, 'SELECT team_id FROM gk_work_orders WHERE id=?', payload.workOrder)
    await assigneeFits(env, payload.assignee, order.team_id)
    insist(payload.assignee !== state.assignee, 'already_assigned', 409)
    const eligible = await one(env, `SELECT m.id,m.role,m.status,m.operator_id,o.status AS operator_status,o.role AS operator_role,
      sm.status AS site_status,tm.added_at AS team_joined_at FROM gk_members m LEFT JOIN oa_operators o ON o.id=m.operator_id
      LEFT JOIN gk_site_memberships sm ON sm.member_id=m.id AND sm.site_id='primary'
      LEFT JOIN gk_team_members tm ON tm.member_id=m.id AND tm.team_id=? WHERE m.id=?`, order.team_id, payload.assignee)
    insist(eligible?.operator_status === 'active' && eligible.site_status === 'active', 'assignee_not_assignable', 409)
    return { workOrder: state.workOrder, version: state.version, rule: state.rule, blockers: state.blockers, queries: state.queries, linked: state.linked, eligible }
  }
  if (kind === 'count') {
    const part = await partDetail(env, actor, payload.part)
    requireMainCountScope(Input.of(payload), part.on_hand - part.main_on_hand)
    const quantityDelta = toMilli(payload.counted, 'counted', { allowZero: true }) - part.main_on_hand
    return { part: part.id, partRevision: part.revision, moves: part.seen,
      number: part.number, unit: part.unit, observed: part.mainOnHand, counted: payload.counted, valueCents: part.main_stock_value,
      quantityDelta: fromMilli(quantityDelta), valueDeltaCents: await varianceValue(env, part.id, quantityDelta),
      movements: part.moves.filter((move: Row) => move.storeroom === 'main')
        .map((move: Row) => ({ id: move.id, kind: move.kind, quantity: move.quantity, valueCents: move.value_cents, workOrder: move.work_order_id, at: move.at })),
    }
  }
  const asset = await one(env, 'SELECT id, revision FROM gk_assets WHERE id = ?', payload.asset)
  insist(asset, 'asset_not_found', 404)
  if (kind === 'corrective' && payload.outcome) {
    const report = await readOutcome(env, actor, payload.outcome)
    insist(report.subject.asset === asset.id, 'outcome_asset_mismatch', 409)
    insist(['unproven', 'worsening', 'no_improvement'].includes(report.status), 'investigation_not_required', 409)
    // A fresh comparison is computed without rewriting or adding retained assessments.
    const current = await assessOutcome(env, actor, Input.of({ window: report.source.window }), false)
    insist(current.id === report.id && current.source.sourceHash === report.source.sourceHash, 'outcome_stale', 409)
    return { asset: asset.id, assetRevision: asset.revision, outcome: report.id, sourceHash: report.source.sourceHash, window: report.source.window }
  }
  return { asset: asset.id, assetRevision: asset.revision }
}

function payloadOf(kind: Kind, input: Input): Record<string, string> {
  const fields: Record<Kind, [string, boolean][]> = {
    schedule: [['asset', true], ['checklist', true], ['title', true], ['everyDays', false], ['meter', false], ['everyUnits', false], ['firstDue', false], ['firstDueMeter', false], ['assignee', false]],
    corrective: [['asset', true], ['title', true], ['description', false], ['due', true], ['assignee', false], ['outcome', false]],
    count: [['part', true], ['counted', true], ['note', false], ['storeroom', false]],
    interval: [['schedule', true], ['everyDays', false], ['everyUnits', false], ['from', true], ['to', true], ['peers', true], ['rollbackPlan', true], ['rollbackOf', false], ['outcome', false]],
    merge: [['source', true], ['canonical', true], ['reason', true]],
    reassign: [['workOrder', true], ['assignee', true], ['note', true]],
    repair: repairFields.map(name => [name, true]),
  }
  const payload: Record<string, string> = {}
  for (const [name, required] of fields[kind]) {
    const value = input.text(name, { optional: !required, max: name === 'reason' ? 1000 : 2000 })
    if (value) payload[name] = value
  }
  if (kind === 'interval' && payload.everyUnits) payload.everyUnits = meterNumber(payload.everyUnits, 'everyUnits')
  return payload
}

/** A validated proposal as one insert and its audit entry, so a caller can commit it inside its own guarded batch. */
export async function draftProposal(env: Bindings, actor: Actor, kind: Kind, reasoning: string, raw: Record<string, unknown>, vibration?: VibrationEvidence) {
  const payload = payloadOf(kind, Input.of(raw))
  // Validate now so the approver sees a proposal that would run today.
  if (kind === 'schedule') await scheduleFields(env, Input.of(payload))
  if (kind === 'corrective') { insist(isDate(payload.due), 'invalid_due'); insist(await one(env, 'SELECT 1 FROM gk_assets WHERE id = ? AND retired_at IS NULL', payload.asset), 'asset_not_found', 404) }
  if (kind === 'count') toMilli(payload.counted, 'counted', { allowZero: true })
  const source = await basisOf(env, kind, payload, actor)
  const basis = vibration ? { ...source, vibration } : source
  const json = JSON.stringify(payload), basisJson = JSON.stringify(basis), id = newId()
  const hash = await sha256Hex(kind === 'repair' ? JSON.stringify([json, basisJson]) : json)
  return { id, kind, hash,
    statement: stmt(env, `INSERT INTO ${proposalTable(kind)} (id, kind, payload_json, payload_hash, basis_json, reasoning, prepared_by, prepared_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, kind, json, hash, basisJson, reasoning, actor.id, now()),
    audit: { actor: actor.id, action: 'proposal.prepare', subject: id, detail: { kind, hash } } }
}

export async function prepare(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'proposal.prepare')
  const kind = input.text('kind', { max: 20 }) as Kind
  insist(KINDS.includes(kind), 'invalid_kind')
  const reasoning = input.text('reasoning', { max: 4000 })
  const revision = kind === 'repair' ? await auditRevision(env) : null
  const payload = kind === 'repair' && input.has('finding')
    ? Object.fromEntries(repairFields.map(name => [name, input.text(name)]))
    : input.json('payload') as Record<string, unknown>
  const draft = await draftProposal(env, actor, kind, reasoning, payload)
  await commit(env, [...(revision === null ? [] : [auditFence(env, revision)]), draft.statement], draft.audit)
  return { id: draft.id, kind, hash: draft.hash }
}

/** Ingest may stage a held draft. One watch links to one proposal until the feed returns below the warning band. */
export async function stageVibrationWarning(env: Bindings, actor: Actor, meter: string, source: string) {
  for (let attempt = 0; ; attempt++) {
    const revision = await auditRevision(env)
    const watch = await vibrationWatch(env, meter)
    if (!watch || watch.source !== source) return null
    const trend = await vibrationTrend(env, watch, localNow(actor.zone))
    const latest = trend.readings.at(-1)
    try {
      if (trend.recovery && watch.warnedOn && trend.recovery.takenOn >= watch.warnedOn) {
        await commit(env, [auditFence(env, revision),
          stmt(env, 'UPDATE gk_vibration_watches SET proposal_id=NULL, warned_on=NULL WHERE meter_id=?', meter)],
          { actor: actor.id, action: 'meter.vibration.reset', subject: watch.asset, detail: { meter, reading: trend.recovery.id, proposal: watch.proposal } })
      }
      if (trend.status !== 'early_warning') return { status: trend.status, proposal: null }
      const manual = await vibrationManual(env, watch, actor.today)
      if (!watch.leadActive || (watch.manualRevision && !manual?.current)) return { status: trend.status, proposal: null }
      if (watch.proposal) return { status: trend.status, proposal: watch.proposal }
      requireCapability(actor, 'proposal.prepare')
      const evidence = await vibrationEvidence(env, watch, trend.readings, manual?.reference ?? null)
      const draft = await draftProposal(env, actor, 'corrective',
        'Three fresh vibration samples rose into the warning band. A qualified maintainer should verify the reading and inspect the asset. Changes in operating load or sensor mounting could also explain the rise.',
        { asset: watch.asset, title: 'Investigate rising vibration', due: actor.today,
          description: `Review ${watch.name} on ${watch.assetTag} with ${watch.leadName}. Verify the sensor mounting and operating conditions, then inspect the equipment under the site's safety procedure.` }, evidence)
      await commit(env, [auditFence(env, revision), draft.statement,
        stmt(env, 'UPDATE gk_vibration_watches SET proposal_id=?, warned_on=? WHERE meter_id=?', draft.id, latest!.takenOn, meter)],
        { ...draft.audit, detail: { ...draft.audit.detail, origin: 'vibration_watch', meter, lead: watch.lead, readings: trend.readings.map(reading => reading.id) } })
      return { status: trend.status, proposal: draft.id }
    } catch (error) {
      if (!(error instanceof GasketError) || error.code !== 'stale' || attempt === 3) throw error
    }
  }
}

/** Resolve only an existing corrective proposal; no caller-supplied payload reaches work creation. */
export async function correctiveProposal(env: Bindings, actor: Actor, id: string, hash: string, revision: number, completed = false) {
  requireCapability(actor, 'proposal.decide')
  requireCapability(actor, 'work.create')
  insist(!actor.service, 'service_scope_forbidden', 403)
  const proposal = await one(env, 'SELECT * FROM gk_proposals WHERE id=?', id)
  insist(proposal, 'proposal_not_found', 404)
  insist(proposal.kind === 'corrective', 'proposal_kind_unsupported', 409)
  insist(proposal.payload_hash === hash && await sha256Hex(proposal.payload_json) === hash, 'proposal_changed', 409)
  const payload = JSON.parse(proposal.payload_json) as Record<string, string>, basis = JSON.parse(proposal.basis_json)
  insist(basis.asset === payload.asset && basis.assetRevision === revision, 'proposal_changed', 409)
  // Outcome investigations have additional source dependencies owned by AGENT-004.
  insist(!payload.outcome && !basis.vibration, 'proposal_kind_unsupported', 409)
  const asset = await one(env, 'SELECT id,revision,retired_at FROM gk_assets WHERE id=?', basis.asset)
  insist(asset && !asset.retired_at, 'asset_not_found', 404)
  if (!completed) {
    insist(proposal.status === 'pending', 'already_decided', 409)
    insist(asset.revision === revision, 'proposal_stale', 409)
  }
  return { proposal, payload, basis, asset }
}

const correctiveFence = (env: Bindings, proposal: Row) => {
  const basis = JSON.parse(proposal.basis_json)
  return [
    guard(env, 'proposal_changed', `EXISTS(SELECT 1 FROM gk_proposals WHERE id=? AND status='pending'
      AND kind='corrective' AND payload_hash=? AND payload_json=? AND basis_json=?)`, proposal.id, proposal.payload_hash, proposal.payload_json, proposal.basis_json),
    guard(env, 'proposal_stale', 'EXISTS(SELECT 1 FROM gk_assets WHERE id=? AND revision=? AND retired_at IS NULL)', basis.asset, basis.assetRevision),
  ]
}

/** A policy review preserves the pending native decision; only an explicit allow executes without a person. */
export async function applyExactCorrectiveProposal(env: Bindings, actor: Actor, input: Input) {
  const ctx = agentContext(), policy = agentPolicyFence()
  insist(ctx && policy?.admission, 'forbidden', 403)
  const { proposal, payload, basis } = await correctiveProposal(env, actor, input.text('proposal', { max: 100 }), input.text('hash', { max: 64 }), input.integer('assetRevision', { min: 1, max: 1000000 })!)
  if (policy.disposition === 'review') return { id: proposal.id, status: 'pending', result: null }
  if (policy.disposition === 'approval') {
    // A door approval is genuine only if its person still holds independent native decision authority.
    const approvers = await all(env, `SELECT m.id,CASE WHEN o.role='owner' THEN 'owner' ELSE m.role END AS role
      FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id WHERE m.status='active' AND o.status='active'
      AND (o.role='owner' OR (m.role='lead' AND EXISTS(SELECT 1 FROM gk_site_memberships sm WHERE sm.member_id=m.id AND sm.site_id='primary' AND sm.status='active')))`)
    const decider = approvers.find(person => person.id !== proposal.prepared_by && ctx.approvers.some(mark => mark.id === person.id))
    insist(decider, 'independent_decision_required', 403)
    return decide(env, { ...actor, id: decider.id, role: decider.role }, Input.of({ proposal: proposal.id, hash: proposal.payload_hash, decision: 'approve' }))
  }
  insist(policy.disposition === 'autonomous', 'policy_blocked', 403)
  const receipt = { proposal: proposal.id, hash: proposal.payload_hash, asset: basis.asset, assetRevision: basis.assetRevision,
    mode: 'autonomous', admission: policy.admission, policyRevision: policy.revision, operationId: ctx.operationId, agent: ctx.actor, approvedBy: [] }
  const result = await createCorrective(env, actor, Input.of(payload), { proposal: proposal.id, policyExecution: true, also: resultId => [
    ...correctiveFence(env, proposal),
    stmt(env, `UPDATE gk_proposals SET status='approved',result_id=?,decision_note='Applied under company policy' WHERE id=?`, resultId, proposal.id),
    stmt(env, AUDIT_INSERT, now(), actor.id, actor.id, 'proposal.apply', proposal.id, JSON.stringify({ ...receipt, result: resultId })),
  ] })
  return { id: proposal.id, status: 'applied', result: result.id }
}

export async function decide(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'proposal.decide')
  const revision = await auditRevision(env)
  const proposal = await one(env, 'SELECT * FROM gk_all_proposals WHERE id = ?', input.text('proposal', { max: 100 }))
  insist(proposal, 'proposal_not_found', 404)
  const table = proposalTable(proposal.kind)
  insist(proposal.status === 'pending', 'already_decided', 409)
  insist(proposal.prepared_by !== actor.id, 'own_proposal', 403)
  const decision = input.text('decision', { max: 10 })
  insist(['approve', 'reject'].includes(decision), 'invalid_decision')
  const note = input.text('note', { optional: decision === 'approve', max: 1000 }) || null
  const pending = guard(env, 'already_decided', `EXISTS(SELECT 1 FROM ${table} WHERE id = ? AND status = 'pending')`, proposal.id)
  if (decision === 'reject') {
    await commit(env, [pending, stmt(env, `UPDATE ${table} SET status = 'rejected', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'pending'`, actor.id, now(), note, proposal.id)],
      { actor: actor.id, action: 'proposal.reject', subject: proposal.id, detail: { note } })
    return { id: proposal.id, status: 'rejected' }
  }
  insist(input.text('hash', { max: 64 }) === proposal.payload_hash, 'proposal_changed', 409)
  const payload = JSON.parse(proposal.payload_json) as Record<string, string>
  // Pending pre-upgrade counts retain their original version-bound contract.
  const retainedBasis = JSON.parse(proposal.basis_json)
  const vibration: VibrationEvidence | undefined = retainedBasis.vibration
  if (vibration) await verifyVibrationEvidence(env, actor, proposal.id, vibration)
  const currentBasis = proposal.kind === 'repair' ? await currentRepairBasis(env, actor, payload) : await basisOf(env, proposal.kind, payload, actor)
  const basis = vibration ? { ...currentBasis, vibration } : currentBasis
  const comparedBasis = proposal.kind === 'count' && !Object.hasOwn(retainedBasis, 'quantityDelta')
    ? { part: (basis as any).part, partRevision: (basis as any).partRevision, moves: (basis as any).moves } : basis
  insist(JSON.stringify(comparedBasis) === proposal.basis_json, 'proposal_stale', 409)
  const command = Input.of(proposal.kind === 'count' ? { ...payload, seen: String((basis as { moves: number }).moves) } : payload)
  // The command and the decision commit in one batch: a second approver finds it decided.
  const also = (resultId: string | null) => [
    ...(['reassign', 'interval', 'merge', 'repair'].includes(proposal.kind) || payload.outcome || vibration ? [auditFence(env, revision)] : []),
    ...(proposal.kind === 'corrective' ? correctiveFence(env, proposal) : []),
    guard(env, 'decision_authority_ended', `EXISTS(SELECT 1 FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id WHERE m.id=?
      AND m.status='active' AND o.status='active' AND (o.role='owner' OR (m.role='lead' AND EXISTS(SELECT 1 FROM gk_site_memberships sm WHERE sm.member_id=m.id AND sm.site_id='primary' AND sm.status='active'))))`, actor.id),
    pending,
    stmt(env, `UPDATE ${table} SET status = 'approved', decided_by = ?, decided_at = ?, decision_note = ?, result_id = ? WHERE id = ?`, actor.id, now(), note, resultId, proposal.id),
    stmt(env, AUDIT_INSERT, now(), actor.id, actor.id, 'proposal.approve', proposal.id, JSON.stringify({ hash: proposal.payload_hash, result: resultId })),
  ]
  if (proposal.kind === 'repair') {
    insist(await sha256Hex(JSON.stringify([proposal.payload_json, proposal.basis_json])) === proposal.payload_hash, 'proposal_changed', 409)
    await commit(env, also(null), [])
    return { id: proposal.id, status: 'approved', result: null }
  }
  const options = { proposal: proposal.id, also }
  const result = proposal.kind === 'merge' ? await approveMerge(env, actor, Input.of({ ...payload, fingerprint: (basis as { fingerprint: string }).fingerprint }), options)
    : proposal.kind === 'interval' ? await applyInterval(env, actor, payload, basis as Awaited<ReturnType<typeof intervalBasis>>, proposal.id, also(payload.schedule))
    : proposal.kind === 'schedule' ? await createSchedule(env, actor, command, options)
    : proposal.kind === 'corrective' ? await createCorrective(env, actor, command, options)
    : proposal.kind === 'reassign' ? await assign(env, actor, command, options)
    : await countPart(env, actor, command, options)
  return { id: proposal.id, status: 'approved', result: result.id }
}

export async function repairPurchaseDraft(env: Bindings, actor: Actor, id: string) {
  requireCapability(actor, 'proposal.decide')
  const proposal = await one(env, "SELECT payload_json,basis_json,payload_hash FROM gk_repair_proposals WHERE id=? AND status='approved'", id)
  insist(proposal, 'proposal_not_found', 404)
  insist(await sha256Hex(JSON.stringify([proposal.payload_json, proposal.basis_json])) === proposal.payload_hash, 'proposal_changed', 409)
  const plan = await currentRepairBasis(env, actor, JSON.parse(proposal.payload_json))
  insist(JSON.stringify(plan) === proposal.basis_json, 'proposal_stale', 409)
  insist(plan.purchaseDraft, 'purchase_draft_not_found', 404)
  return plan.purchaseDraft
}

/** Only corrective application is exposed here; money and maintenance standards keep their native doors. */
export async function correctiveApplication(env: Bindings, actor: Actor, input: Input, completed = false) {
  requireCapability(actor, 'proposal.decide')
  const proposal = await one<Row>(env, 'SELECT * FROM gk_proposals WHERE id=?', input.text('proposal', { max: 100 }))
  insist(proposal, 'proposal_not_found', 404)
  insist(proposal.kind === 'corrective', 'unsupported_proposal_kind', 409)
  insist(input.text('hash', { max: 64 }) === proposal.payload_hash, 'proposal_changed', 409)
  const payload = JSON.parse(proposal.payload_json) as Record<string, string>
  insist(!JSON.parse(proposal.basis_json).vibration, 'proposal_kind_unsupported', 409)
  if (completed && proposal.status === 'approved' && proposal.result_id) return { proposal, payload, basis: JSON.parse(proposal.basis_json) }
  insist(proposal.status === 'pending', 'already_decided', 409)
  const basis = await basisOf(env, 'corrective', payload, actor)
  insist(JSON.stringify(basis) === proposal.basis_json, 'proposal_stale', 409)
  return { proposal, payload, basis }
}

/** The application receipt, source fence, work and attribution commit together. Review invents no human decision. */
export async function applyCorrectiveProposal(env: Bindings, actor: Actor, input: Input, disposition: string) {
  const ctx = agentContext()
  insist(ctx, 'agent_policy_required', 403)
  const revision = await auditRevision(env)
  const { proposal, payload, basis } = await correctiveApplication(env, actor, input)
  if (disposition === 'review') return { id: proposal.id, status: 'pending', result: null }
  insist(['autonomous', 'approval'].includes(disposition), 'agent_policy_required', 403)
  let approver: string | null = null
  if (disposition === 'approval') {
    for (const person of ctx.approvers) {
      if (person.id === actor.id || person.id === proposal.prepared_by) continue
      const eligible = await one(env, `SELECT 1 FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id
        WHERE m.id=? AND m.status='active' AND o.status='active' AND (o.role='owner' OR (m.role='lead'
          AND EXISTS(SELECT 1 FROM gk_site_memberships WHERE site_id='primary' AND member_id=m.id AND status='active')))`, person.id)
      if (eligible) { approver = person.id; break }
    }
    insist(approver, 'independent_decision_required', 403)
  }
  const also = (result: string) => [
    auditFence(env, revision),
    guard(env, 'already_decided', "EXISTS(SELECT 1 FROM gk_proposals WHERE id=? AND status='pending' AND payload_hash=? AND basis_json=?)", proposal.id, proposal.payload_hash, proposal.basis_json),
    ...(approver ? [guard(env, 'independent_decision_required', `EXISTS(SELECT 1 FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id
      WHERE m.id=? AND m.status='active' AND o.status='active' AND (o.role='owner' OR (m.role='lead'
        AND EXISTS(SELECT 1 FROM gk_site_memberships WHERE site_id='primary' AND member_id=m.id AND status='active'))))`, approver)] : []),
    stmt(env, "UPDATE gk_proposals SET status='approved',decided_by=?,decided_at=?,decision_note=?,result_id=? WHERE id=?", approver, now(),
      approver ? 'Independent company-policy approval' : 'Company policy authorized agent execution; no human approval asserted.', result, proposal.id),
    stmt(env, AUDIT_INSERT, now(), actor.id, actor.id, 'proposal.apply', proposal.id, JSON.stringify({
      hash: proposal.payload_hash, result, basis, disposition, preparedBy: ctx.actor, approvers: ctx.approvers, operationId: ctx.operationId,
    })),
  ]
  const result = await createCorrective(env, actor, Input.of(payload), { proposal: proposal.id, also })
  return { id: proposal.id, status: 'approved', result: result.id }
}

export async function proposalList(env: Bindings, _actor: Actor) {
  const rows = await all(env, `SELECT p.*, COALESCE((SELECT json_extract(a.detail,'$.preparedBy.label') FROM gk_audit a WHERE a.subject=p.id AND a.action='proposal.prepare' ORDER BY a.seq LIMIT 1),m.name) AS prepared_by_name, d.name AS decided_by_name FROM gk_all_proposals p LEFT JOIN gk_members m ON m.id = p.prepared_by LEFT JOIN gk_members d ON d.id = p.decided_by
    ORDER BY p.status = 'pending' DESC, p.prepared_at DESC LIMIT 200`)
  return Promise.all(rows.map(async row => ({ ...row, ...(row.kind === 'corrective' && row.status === 'approved' && !row.decided_by && row.decision_note === 'Applied under company policy' ? { status: 'applied' } : {}), ...(row.kind === 'reassign' ? { source: await sha256Hex(row.basis_json) } : {}), payload: JSON.parse(row.payload_json), basis: JSON.parse(row.basis_json), payload_json: undefined, basis_json: undefined })))
}

/** An existing reassignment, remeasured through native facts, never model-supplied evidence. */
export async function reassignmentProposal(env: Bindings, actor: Actor, id: string, hash: string, source: string, completed = false) {
  requireCapability(actor, 'work.assign')
  const proposal = await one(env, "SELECT * FROM gk_proposals WHERE id=? AND kind='reassign'", id)
  insist(proposal, 'proposal_not_found', 404)
  insist(hash === proposal.payload_hash && source === await sha256Hex(proposal.basis_json), 'proposal_changed', 409)
  const payload = JSON.parse(proposal.payload_json) as Record<string, string>
  const basis = JSON.parse(proposal.basis_json)
  if (!completed) {
    insist(proposal.status === 'pending', 'already_decided', 409)
    const current = await basisOf(env, 'reassign', payload, actor)
    insist(JSON.stringify(current) === proposal.basis_json, 'proposal_stale', 409)
  }
  return { proposal, payload, basis, source }
}

/** Only a running, policy-admitted agent call may use the autonomous application path. */
export async function applyReassignment(env: Bindings, actor: Actor, input: Input) {
  const ctx = agentContext(), policy = agentPolicyFence()
  insist(ctx && policy, 'forbidden', 403)
  const revision = await auditRevision(env)
  const { proposal, payload, basis, source } = await reassignmentProposal(env, actor,
    input.text('proposal', { max: 100 }), input.text('hash', { max: 64 }), input.text('source', { max: 64 }))
  const admission = await one(env, `SELECT id,row,evidence FROM agent_door_audit
    WHERE json_extract(row,'$.operation_id')=? AND json_extract(row,'$.tool')='gasket.proposals.reassign'
      AND json_extract(row,'$.outcome')='running' ORDER BY sequence DESC LIMIT 1`, ctx.operationId)
  insist(admission, 'agent_policy_changed', 409)
  const decision = JSON.parse(admission.row), evidence = JSON.parse(admission.evidence)
  const envelope = policy.envelope ? JSON.parse(policy.envelope) : null
  const document = envelope?.document ?? (policy.local_document ? JSON.parse(policy.local_document) : null)
  insist(decision.sponsor.id === actor.id && decision.agent.id === ctx.agent.id && decision.idempotency_key === ctx.idempotencyKey
    && decision.revision === (envelope?.revision ?? policy.local_revision) && canonical(document) === canonical(evidence.document)
    && ['autonomous','review','approval'].includes(decision.decision), 'agent_policy_changed', 409)
  // A company-required approval is a genuine current person's decision, retained separately from preparation.
  const decider = decision.decision === 'approval' ? ctx.approvers.find(person => person.id !== proposal.prepared_by) : null
  if (decision.decision === 'approval') {
    insist(decider, 'own_proposal', 403)
    const member = await one(env, `SELECT m.id FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id
      WHERE m.id=? AND m.status='active' AND o.status='active' AND (o.role='owner' OR m.role='lead')`, decider!.id)
    insist(member, 'forbidden', 403)
  }
  const team = (await one(env, 'SELECT team_id FROM gk_work_orders WHERE id=?', payload.workOrder)).team_id
  const also = (result: string) => [
    auditFence(env, revision),
    guard(env, 'assignee_not_assignable', `EXISTS(SELECT 1 FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id
      JOIN gk_site_memberships sm ON sm.member_id=m.id AND sm.site_id='primary'
      WHERE m.id=? AND m.status='active' AND m.role=? AND o.status='active' AND o.role=? AND sm.status='active'
      AND (? IS NULL OR EXISTS(SELECT 1 FROM gk_team_members tm WHERE tm.team_id=? AND tm.member_id=m.id AND tm.added_at IS ?)))`,
      basis.eligible.id, basis.eligible.role, basis.eligible.operator_role, team,
      team, basis.eligible.team_joined_at),
    ...(decider ? [guard(env, 'agent_authority_ended', `EXISTS(SELECT 1 FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id
      JOIN gk_site_memberships sm ON sm.member_id=m.id AND sm.site_id='primary'
      WHERE m.id=? AND m.status='active' AND o.status='active' AND sm.status='active' AND (o.role='owner' OR m.role='lead'))`, decider.id)] : []),
    guard(env, 'agent_policy_changed', "EXISTS(SELECT 1 FROM agent_door_audit WHERE id=? AND row=? AND evidence=?)", admission.id, admission.row, admission.evidence),
    guard(env, 'already_decided', "EXISTS(SELECT 1 FROM gk_proposals WHERE id=? AND status='pending' AND payload_hash=? AND basis_json=?)", proposal.id, proposal.payload_hash, proposal.basis_json),
    stmt(env, `UPDATE gk_proposals SET status='approved',decided_by=?,decided_at=?,decision_note=?,result_id=? WHERE id=?`,
      decider?.id ?? null, now(), `Company policy ${decision.revision}: ${decision.decision}; decision ${decision.decision_id ?? decision.id}`, result, proposal.id),
    stmt(env, AUDIT_INSERT, now(), actor.id, actor.id, 'proposal.apply', proposal.id, JSON.stringify({
      hash: proposal.payload_hash, source, basis, result, decision: decision.decision_id ?? decision.id, disposition: decision.decision,
      preparedBy: ctx.actor, approvers: ctx.approvers, operationId: ctx.operationId,
    })),
  ]
  await assign(env, actor, Input.of({ ...payload, version: basis.version }), { proposal: proposal.id, also })
  return { id: proposal.id, status: 'approved', result: payload.workOrder }
}
