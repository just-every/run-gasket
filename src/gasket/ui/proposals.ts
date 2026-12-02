import { intervalEvidenceCard } from './interval-evidence'
// Agent proposals waiting for a person's decision, and the decisions made.
import type { Bindings } from '../../auth.server'
import branding from '../../branding.json'
import { can, type Actor } from '../actor'
import { all } from '../core'
import { showDate, showInstant, showLocal } from '../dates'
import { proposalList, repairPlanOptions, type RepairPlan } from '../proposals'
import { MAX_REQUISITION_LINES } from '../requisitions'
import { QUALIFICATION_PROVENANCE } from '../safety'
import { stepSummary } from '../steps'
import type { VibrationEvidence } from '../reliability'
import { amount, area, card, field, form, h, hidden, select, table, tag, woNumber } from './html'
import { page } from './shell'

const KIND: Record<string, string> = { merge: 'Duplicate part merge', interval: 'PM interval change', reassign: 'Reassignment', schedule: 'Preventive schedule', corrective: 'Corrective work order', count: 'Parts count', repair: 'Repair plan' }
const LABELS: Record<string, string> = { source: 'Duplicate part', canonical: 'Keep as canonical part', reason: 'Merge reason', outcome: 'Outcome comparison', schedule: 'Schedule', from: 'Evidence from', to: 'Evidence through', peers: 'Peer assets', rollbackPlan: 'Rollback plan', rollbackOf: 'Original approval', workOrder: 'Work order', asset: 'Asset', checklist: 'Checklist', title: 'Title', everyDays: 'Every (days)', meter: 'Meter', everyUnits: 'Every (units)', firstDue: 'First due', firstDueMeter: 'First due at', assignee: 'Maintainer', description: 'Details', due: 'Due', part: 'Part', counted: 'Counted', note: 'Note' }

function vibrationEvidenceSection(evidence: VibrationEvidence) {
  return h`<h3>Vibration evidence</h3>
    <p>${evidence.meterName} · ${evidence.source} · Accountable lead: ${evidence.lead.name}</p>
    <p>Warning ${amount(evidence.warning, evidence.unit)} · Alarm ${amount(evidence.alarm, evidence.unit)} · Maximum gap ${evidence.maxGapMinutes} min</p>
    ${evidence.manual ? h`<p>OEM reference <a href="/app/documents/${evidence.manual.id}">${evidence.manual.title}, rev ${evidence.manual.revision}</a> · ${evidence.manual.section} · ${evidence.manual.source}</p>` : ''}
    <ul class="gk-plain-list">${evidence.readings.map(reading => h`<li><a href="/app/assets/${evidence.asset}#reading-${reading.id}">${showLocal(reading.takenOn)} · ${amount(reading.value, evidence.unit)}</a>${reading.correction ? ' · Corrected' : ''}</li>`)}</ul>
    <h3>Comparable repairs</h3>
    ${evidence.repairs.length ? h`<ul class="gk-plain-list">${evidence.repairs.map(repair => h`<li><a href="/app/work/${repair.work.id}">${woNumber(repair.work.number)} · ${repair.work.title}</a><span class="gk-sub">${repair.failureMode} · ${showLocal(repair.endedOn)}</span></li>`)}</ul>` : h`<p>No pair of completed repairs with a shared failure mode was found on this asset in the prior year.</p>`}
    <p class="gk-sub">The readings support a rising trend. The cause still needs inspection.</p>`
}

function repairEvidence(id: string, plan: RepairPlan, approved: boolean, actor: Actor) {
  const { fault, asset, procedure, bom, slot, parts, purchaseDraft } = plan
  const window = (span: { starts: string; ends: string }) => `${showLocal(span.starts)} to ${showLocal(span.ends)}`
  const batches = Math.ceil((purchaseDraft?.lines.length ?? 0) / MAX_REQUISITION_LINES)
  return h`<dl class="gk-pairs">
    <div><dt>Recorded fault</dt><dd><a href="/app/work/${fault.workOrder}#findings">WO-${fault.workNumber}</a> · ${fault.text}${fault.failureMode ? h` · ${fault.failureMode}` : ''}</dd></div>
    <div><dt>Asset and bill of materials</dt><dd><a href="/app/assets/${asset.id}#bom">${asset.tag} · ${asset.name}</a> · Revision ${bom.revision}</dd></div>
    <div><dt>Production window</dt><dd>${window(slot.window)} (${slot.zone})</dd></div>
    <div><dt>Proposed repair slot</dt><dd>${window(slot)} · ${slot.duration} minutes</dd></div>
    <div><dt>Technician</dt><dd>${slot.technician.name} · ${slot.technician.qualifications.map(q => `${q.qualification} (expires ${showDate(q.expires)})`).join(', ')}<span class="gk-sub">${QUALIFICATION_PROVENANCE}</span></dd></div>
    <div><dt>Tools</dt><dd>${slot.tools.map(tool => h`<div>${tool.name} (${tool.identifier}) · calibrated through ${showDate(tool.calibrationDue)}</div>`)}</dd></div>
    </dl>
    <details><summary>Procedure · ${procedure.name}, revision ${procedure.revision}</summary>
      <p><a href="/app/checklists/${procedure.id}">Open procedure revisions</a></p>
      ${procedure.safety?.hazard ? h`<p><strong>Safety prerequisite, revision ${procedure.safety.revision}</strong> · ${procedure.safety.hazard}. ${procedure.safety.isolation}</p>` : ''}
      <ol>${procedure.steps.map(step => h`<li>${step.text}<span class="gk-sub">${stepSummary(step, procedure.steps)}</span></li>`)}</ol>
    </details>
    ${table(['BOM part', 'Selected part', 'Needed', 'Available to repair', 'Shortfall'], parts.map(line => [
      `${line.requested.number} · ${line.requested.name}`, h`<a href="/app/parts/${line.chosen.canonicalId}">${line.chosen.number}</a>`,
      `${line.quantity} ${line.chosen.unit}`, line.available, line.shortage,
    ]), 'Repair parts', { wrap: [0, 1] })}
    ${purchaseDraft ? h`<h3>Purchase request draft</h3><p>${purchaseDraft.reason}</p>
      <ul>${purchaseDraft.lines.map(line => h`<li>${line.description} · ${line.quantity} ${line.unit}</li>`)}</ul>
      ${approved && can(actor, 'proposal.decide') ? Array.from({ length: batches }, (_, index) => h`<p><a href="/app/purchasing?repairPlan=${id}&amp;batch=${index + 1}#request-purchase">${batches === 1 ? 'Open draft in Purchasing' : `Open purchasing draft ${index + 1} of ${batches}`}</a></p>`) : ''}` : ''}
    <p class="gk-sub">Approval records the plan. Confirm parts and book resources through Planning before the repair.</p>`
}

async function repairForm(env: Bindings, actor: Actor, selectedFinding: string) {
  if (!can(actor, 'proposal.prepare')) return ''
  const { findings, procedures } = await repairPlanOptions(env, actor, selectedFinding)
  if (!findings.length || !procedures.length) return card('Draft a repair plan', h`<p>Record an asset finding and publish a repair checklist to draft a plan.</p>`, { id: 'draft-repair-plan' })
  return card('Draft a repair plan', form('proposal.prepare', '/app/proposals', h`${hidden('kind', 'repair')}
    ${select('Recorded fault', 'finding', findings.map(item => ({ value: item.id, label: item.label })), selectedFinding, { blank: 'Choose a finding' })}
    ${select('Repair procedure', 'checklist', procedures.map(item => ({ value: item.id, label: item.label })), '', { blank: 'Choose a checklist' })}
    ${field('Required qualification', 'qualification', { attrs: 'maxlength="80"', hint: 'Use the name recorded in Resource settings.' })}
    <div class="gk-grid">${field('Window starts', 'starts', { type: 'datetime-local' })}${field('Window ends', 'ends', { type: 'datetime-local' })}${field('Repair duration (minutes)', 'durationMinutes', { type: 'number', attrs: 'min="1" max="1439"' })}</div>
    ${area('Reason for the plan', 'reasoning')}`, 'Draft repair plan', { secondary: true }), { id: 'draft-repair-plan' })
}

export async function proposalsPage(env: Bindings, actor: Actor, url: URL) {
  const [rows, draft] = await Promise.all([proposalList(env, actor), repairForm(env, actor, url.searchParams.get('finding') ?? '')])
  // Show the records a proposal names by their business names; the ids stay in Details.
  const [registerNames, workNames, scheduleNames] = await Promise.all([
    all(env, `SELECT id, tag || ' ' || name AS label FROM gk_assets UNION ALL SELECT id, number || ' ' || name FROM gk_parts
      UNION ALL SELECT id, name FROM gk_members UNION ALL SELECT id, name FROM gk_checklists UNION ALL SELECT id, name || ' (' || unit || ')' FROM gk_meters`),
    all(env, "SELECT id, 'WO-' || number || ' ' || title AS label FROM gk_work_orders"),
    all(env, "SELECT id, title AS label FROM gk_schedules"),
  ])
  const names = new Map<string, string>([...registerNames, ...workNames, ...scheduleNames].map(row => [row.id, row.label]))
  const show = (key: string, value: string) => key === 'outcome' ? h`<a href="/api/gasket/outcomes/${value}">Read retained comparison</a>` : key === 'peers' ? value.split(',').map(id => names.get(id.trim()) ?? id.trim()).join('; ') : ['due', 'firstDue'].includes(key) ? showDate(value) : names.get(value) ?? value
  const decider = can(actor, 'proposal.decide')
  // The first proposal this person may decide gets the page's primary action.
  const first = rows.find(row => decider && row.status === 'pending' && row.prepared_by !== actor.id)
  const result = (row: any) => row.kind === 'merge' && row.status === 'approved' ? h`<p><a href="/app/parts/${row.result_id}">Open the canonical part</a></p>` : row.kind === 'reassign' && row.status === 'approved' ? h`<p><a href="/app/work/${row.result_id}">Open the reassigned work order</a></p>` : !['approved', 'applied'].includes(row.status) || !row.result_id ? '' : row.kind === 'corrective' ? h`<p><a href="/app/work/${row.result_id}">Open the work order it raised</a></p>`
    : ['schedule', 'interval'].includes(row.kind) ? h`<p><a href="/app/schedules">${row.kind === 'interval' ? 'See the revised schedule' : 'See the schedule it created'}</a></p>` : h`<p><a href="/app/parts/${row.payload.part}">See the part's count</a></p>`
  const items = rows.map(row => card(KIND[row.kind], h`<p>${row.reasoning}</p>
    ${row.kind === 'repair' ? repairEvidence(row.id, row.basis, row.status === 'approved', actor) : h`<p class="gk-eyebrow">What it will change</p><dl class="gk-pairs">${Object.entries(row.payload as Record<string, string>).map(([key, value]) => h`<div><dt>${LABELS[key] ?? key}</dt><dd>${show(key, value)}</dd></div>`)}</dl>`}
    ${row.kind === 'interval' ? intervalEvidenceCard(row, actor) : ''}
    ${row.basis.vibration ? vibrationEvidenceSection(row.basis.vibration) : ''}
    ${row.kind === 'count' && row.basis.quantityDelta !== undefined ? h`<p class="gk-eyebrow">Retained count impact</p>
      <p><a href="/api/gasket/parts/${row.basis.part}/insights">${row.basis.number}: read stock evidence</a></p>
      <p>Recorded: ${row.basis.observed} ${row.basis.unit}, USD ${(row.basis.valueCents / 100).toFixed(2)}. Physically counted: ${row.basis.counted} ${row.basis.unit}.</p>
      <p>Quantity adjustment: ${row.basis.quantityDelta} ${row.basis.unit}; value adjustment: USD ${(row.basis.valueDeltaCents / 100).toFixed(2)}. Approval records a count variance, never a physical receipt.</p>
      <details><summary>Retained count sources (${row.basis.movements.length})</summary>${row.basis.movements.map((move: any) => h`<p>${move.kind}: ${move.quantity}, USD ${(move.valueCents / 100).toFixed(2)} · ${showInstant(move.at, actor.zone)}${move.workOrder ? h` · <a href="/app/work/${move.workOrder}">Open source work</a>` : ''}</p>`)}</details>` : ''}
    ${row.kind === 'merge' ? h`<p class="gk-eyebrow">Retained stock and value</p>
      ${row.basis.balances.map((balance: any) => h`<p><a href="/app/parts/${balance.id}">${balance.number}</a>: ${balance.quantity} ${balance.unit}, USD ${(balance.valueCents / 100).toFixed(2)}</p>`)}
      <p>Combined: ${row.basis.combined.quantity} ${row.basis.combined.unit}, USD ${(row.basis.combined.valueCents / 100).toFixed(2)}. Quantity adjustment: ${row.basis.quantityDelta}; value adjustment: USD ${(row.basis.valueDeltaCents / 100).toFixed(2)}.</p>
      <p>${row.basis.consequence}</p><p>${row.basis.boundary}</p>
      <details><summary>Source stock movements (${row.basis.movements.length})</summary>${row.basis.movements.map((move: any) => h`<p>${move.kind}: ${move.quantity}, USD ${(move.valueCents / 100).toFixed(2)} · ${showInstant(move.at, actor.zone)} · <a href="/app/parts/${move.part}">Open retained source history</a></p>`)}</details>` : ''}
    <p class="gk-sub">Prepared by ${row.prepared_by_name} · ${showInstant(row.prepared_at, actor.zone)}${row.decided_by_name ? ` · ${row.status === 'approved' ? 'approved' : 'rejected'} by ${row.decided_by_name} ${showInstant(row.decided_at, actor.zone)}` : ''}${row.status === 'applied' ? ' · Applied by company policy; no human approval recorded' : ''}${row.decision_note ? ` · ${row.decision_note}` : ''}</p>
    ${decider && row.status === 'pending' && row.prepared_by !== actor.id ? h`<div class="gk-split">
      ${form('proposal.decide', '/app/proposals', h`${hidden('proposal', row.id)}${hidden('decision', 'approve')}${hidden('hash', row.payload_hash)}`, row.kind === 'repair' ? 'Approve plan' : 'Approve and run', { secondary: row !== first })}
      ${form('proposal.decide', '/app/proposals', h`${hidden('proposal', row.id)}${hidden('decision', 'reject')}${field('Reason to reject', 'note')}`, 'Reject', { secondary: true })}</div>` : ''}
    ${result(row)}`,
  { id: `proposal-${row.id}`, extra: tag(row.status === 'pending' ? 'Pending' : row.status === 'approved' ? 'Approved' : row.status === 'applied' ? 'Applied' : 'Rejected') }))
  return page(env, 'Proposals', actor, h`<h1>Proposals</h1><p class="gk-lede">Company policy may allow an authorized corrective proposal to run. Held proposals need a different maintenance lead or owner to approve or reject the exact proposal. Changed source records refuse application.</p>
    ${draft}
    ${rows.length ? items : h`<div class="gk-empty"><h2>No proposals yet</h2><p>An agent with its own access prepares proposals through ${branding.name}'s API.</p></div>`}`, { url })
}
