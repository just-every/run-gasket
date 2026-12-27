import { safetyGuards } from './safety'
// Clause 9: submit for review, then a supervisor approves the exact version
// they read, or returns it with a reason. Approval closes the work order and
// moves its schedule on. Nobody approves work they did.
import type { Bindings } from '../auth.server'
import { requireCapability, type Actor } from './actor'
import { all, commit, guard, insist, newId, now, one, stmt } from './core'
import { recordedWorkSql } from './work-contributors'
import { enqueueWorkEmail } from './work-email'
import type { Input } from './input'
import { releaseWithWork } from './reservations'
import { advanceStatements } from './schedules'
import { certificateStatements } from './calibration'
import { DEFAULT_COMPLETION_SUMMARY } from './requests'
import { OPEN, workOrder, workOrderDetail } from './work'
import { applies, type Answer, type ChecklistItem } from './steps'

export async function submit(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'work.do')
  const order = await workOrder(env, input.text('workOrder', { max: 100 }))
  insist(order.assignee_id === actor.id, 'not_your_work', 403)
  insist(['open', 'in_progress', 'returned'].includes(order.status), 'work_order_not_open', 409)
  const version = input.integer('version', { min: 1, max: 1_000_000 })
  insist(version === order.version, 'stale', 409)
  const detail = await workOrderDetail(env, actor, order.id)
  insist(!detail.missing.length, 'not_ready_for_review', 409, { missing: detail.missing })
  await commit(env, [
    ...await safetyGuards(env, actor, order),
    guard(env, 'stale', `EXISTS(SELECT 1 FROM gk_work_orders WHERE id = ? AND version = ? AND status IN ${OPEN})`, order.id, version),
    guard(env, 'downtime_open', 'NOT EXISTS(SELECT 1 FROM gk_downtime WHERE work_order_id = ? AND ended_on IS NULL)', order.id),
    stmt(env, "UPDATE gk_work_orders SET status = 'submitted', version = version + 1, submitted_at = ?, submitted_version = ? WHERE id = ?", now(), version, order.id),
    enqueueWorkEmail(env, 'review_ready', order.id),
  ], { actor: actor.id, action: 'workorder.submit', subject: order.id, detail: { version } })
  return { id: order.id, version: version! + 1 }
}

export async function review(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'work.review')
  const order = await workOrder(env, input.text('workOrder', { max: 100 }))
  insist(order.status === 'submitted', 'not_submitted', 409)
  insist(order.assignee_id !== actor.id && !await didWork(env, order.id, actor.id), 'own_work', 403)
  const version = input.integer('version', { min: 1, max: 1_000_000 })
  insist(version === order.version, 'stale', 409)
  const decision = input.text('decision', { max: 10 })
  insist(['approve', 'return'].includes(decision), 'invalid_decision')
  const reason = input.text('reason', { optional: decision === 'approve', max: 1000 }) || null
  const requesterSummary = input.text('requesterSummary', { optional: true, max: 2000 })
  const reviewedAt = now()
  const id = newId()
  const statements = [
    ...(decision === 'approve' ? await safetyGuards(env, actor, order) : []),
    guard(env, 'stale', "EXISTS(SELECT 1 FROM gk_work_orders WHERE id = ? AND version = ? AND status = 'submitted')", order.id, version),
    stmt(env, 'INSERT INTO gk_reviews (id, work_order_id, version, decision, reason, reviewer, at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, order.id, version, decision === 'approve' ? 'approved' : 'returned', reason, actor.id, reviewedAt),
    decision === 'approve'
      ? stmt(env, "UPDATE gk_work_orders SET status = 'closed', version = version + 1, closed_at = ?, closed_by = ? WHERE id = ?", reviewedAt, actor.id, order.id)
      : stmt(env, "UPDATE gk_work_orders SET status = 'returned', version = version + 1 WHERE id = ?", order.id),
    ...(decision === 'return' ? [enqueueWorkEmail(env, 'returned', order.id)] : []),
    // PART-002: closing ends what the work order still had reserved.
    ...(decision === 'approve' ? [
      releaseWithWork(env, actor, order.id, 'Work order approved and closed'),
      stmt(env, `INSERT INTO gk_request_events(request_id,kind,text,actor,at)
        SELECT id,'completion_summary',?,?,? FROM gk_requests WHERE work_order_id=? AND requester_id IS NOT NULL AND erased_at IS NULL`,
        requesterSummary || DEFAULT_COMPLETION_SUMMARY, actor.id, reviewedAt, order.id),
    ] : []),
  ]
  // ASSET-010: approved calibration work keeps its certificate as the instrument's next version.
  if (decision === 'approve' && order.schedule_id) statements.push(...await certificateStatements(env, actor, order), ...await advanceStatements(env, order.schedule_id, actor.today, order))
  await commit(env, statements, { actor: actor.id, action: decision === 'approve' ? 'workorder.approve' : 'workorder.return', subject: order.id, detail: { review: id, version, reason } })
  return { id: order.id, status: decision === 'approve' ? 'closed' : 'returned' }
}

/**
 * FIELD-004: a supervisor's exception on one step of open work: the step then blocks nothing at submission (a missing
 * answer or photo, or a failure's follow-up). It needs a reason, and nobody excepts a step of work they did.
 */
export async function exceptStep(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'work.review')
  const order = await workOrder(env, input.text('workOrder', { max: 100 }))
  insist(['open', 'in_progress', 'returned'].includes(order.status), 'work_order_not_open', 409)
  insist(order.assignee_id !== actor.id && !await didWork(env, order.id, actor.id), 'own_work', 403)
  if (input.has('version')) insist(input.integer('version', { min: 1, max: 1_000_000 }) === order.version, 'stale', 409)
  insist(order.checklist_revision_id, 'no_checklist', 409)
  const steps = JSON.parse((await one(env, 'SELECT items_json FROM gk_checklist_revisions WHERE id = ?', order.checklist_revision_id))!.items_json) as ChecklistItem[]
  const item = input.integer('item', { max: 1000 })!
  insist(item < steps.length, 'invalid_item')
  const answers = new Map<number, Answer>((await all(env, 'SELECT item, outcome, value FROM gk_results WHERE work_order_id = ?', order.id)).map(row => [row.item, row as unknown as Answer]))
  insist(applies(steps, item, answers), 'step_not_applicable', 409, { step: item + 1 })
  insist(!await one(env, 'SELECT 1 FROM gk_step_exceptions WHERE work_order_id = ? AND item = ?', order.id, item), 'already_excepted', 409)
  const reason = input.text('reason', { max: 1000 }), id = newId()
  await commit(env, [
    guard(env, 'stale', `EXISTS(SELECT 1 FROM gk_work_orders WHERE id = ? AND version = ? AND status IN ${OPEN})`, order.id, order.version),
    stmt(env, 'INSERT INTO gk_step_exceptions (id, work_order_id, item, reason, granted_by, granted_at) VALUES (?, ?, ?, ?, ?, ?)', id, order.id, item, reason, actor.id, now()),
    stmt(env, 'UPDATE gk_work_orders SET version = version + 1 WHERE id = ?', order.id),
  ], { actor: actor.id, action: 'step.except', subject: order.id, detail: { item, step: steps[item].key ?? null, reason } })
  return { id: order.id, exception: id }
}

/** Whether this person recorded anything on the work order, whoever it is assigned to now.
 * Every record bumps the work order's version, so the review's version guard covers a record made after this read. */
export async function didWork(env: Bindings, workOrderId: string, member: string) {
  const found = await one<{ did: number }>(env, `SELECT ${recordedWorkSql('?1', '?2')} AS did`, workOrderId, member)
  return found!.did === 1
}
