import type { Bindings } from '../auth.server'
import { capabilitySql, requireCapability, type Actor } from './actor'
import { commit, guard, insist, now, one, sha256Hex, stmt, type Row } from './core'
import type { Input } from './input'
import { kindOf, stepSummary, type ChecklistItem } from './steps'
import { OPEN, resultStatements, touch, workOrder } from './work'

const ACTION = 'workorder.offline-checklist'
const open = (order: Row) => insist(['open', 'in_progress', 'returned'].includes(order.status), 'work_order_not_open', 409)

export async function offlineWorkContext(env: Bindings, actor: Actor) {
  insist(!actor.service, 'forbidden', 403)
  requireCapability(actor, 'work.do')
  // This identifier binds a browser download to this installation, site and person.
  // It grants no access without the ordinary session and work authorization.
  return { scope: await sha256Hex(JSON.stringify(['offline-work', env.SESSION_SECRET, 'primary', actor.id])) }
}

export async function offlineChecklist(env: Bindings, actor: Actor, id: string) {
  const context = await offlineWorkContext(env, actor)
  const [work, results] = await env.DB.batch([
    stmt(env, `SELECT w.id,w.number,w.title,w.description,w.version,w.status,w.assignee_id,w.checklist_revision_id,
      COALESCE(a.name,w.location) AS place,c.name AS checklist,r.number AS revision,r.items_json
      FROM gk_work_orders w LEFT JOIN gk_assets a ON a.id=w.asset_id
      LEFT JOIN gk_checklist_revisions r ON r.id=w.checklist_revision_id
      LEFT JOIN gk_checklists c ON c.id=r.checklist_id WHERE w.id=?`, id),
    stmt(env, 'SELECT item,outcome,value,note FROM gk_results WHERE work_order_id=? ORDER BY item', id),
  ])
  const order = work.results[0] as Row | undefined
  insist(order, 'work_order_not_found', 404)
  insist(order.assignee_id === actor.id, 'not_your_work', 403)
  open(order)
  insist(order.items_json, 'no_checklist', 409)
  const steps = JSON.parse(order.items_json) as ChecklistItem[]
  return {
    ...context, id, number: order.number, title: order.title, description: order.description, place: order.place,
    version: order.version, revisionId: order.checklist_revision_id, revision: order.revision, checklist: order.checklist,
    steps: steps.map(step => ({ ...step, kind: kindOf(step), summary: stepSummary(step, steps) })),
    results: results.results,
  }
}

export async function syncOfflineChecklist(env: Bindings, actor: Actor, id: string, input: Input, bytes: Uint8Array) {
  const { scope } = await offlineWorkContext(env, actor)
  insist(input.text('scope', { max: 64 }) === scope, 'offline_scope_changed', 403)
  const order = await workOrder(env, id)
  insist(order.assignee_id === actor.id, 'not_your_work', 403)
  // Hash the route as well as the payload identity. The key can never replay for another job.
  const key = input.text('submissionKey', { max: 36 })
  insist(/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(key), 'invalid_submission_key')
  const keyHash = await sha256Hex(`${ACTION}:${key}`)
  const fingerprint = await sha256Hex(`${id}:${await sha256Hex(bytes)}`)
  const readReceipt = async () => {
    const receipt = await one(env, 'SELECT action,fingerprint,role,result_json FROM gk_api_writes WHERE actor_id=? AND key_hash=?', actor.id, keyHash)
    if (!receipt) return null
    insist(receipt.action === ACTION && receipt.fingerprint === fingerprint, 'idempotency_key_conflict', 409)
    insist(receipt.role === actor.role, 'idempotency_authority_changed', 403)
    return { ...JSON.parse(receipt.result_json), replayed: true }
  }
  const kept = await readReceipt()
  if (kept) return kept
  try {
    open(order)
    insist(order.version === input.integer('version', { min: 1, max: Number.MAX_SAFE_INTEGER }), 'stale', 409)
    insist(order.checklist_revision_id === input.text('revision', { max: 100 }), 'stale', 409)
    const plan = await resultStatements(env, actor, input, order, { offline: true })
    const capability = capabilitySql(actor.sessionId, 'work.do')
    const receipt = { id, version: order.version + 1 }
    await commit(env, [
      guard(env, 'offline_access_ended', capability.sql, ...capability.params),
      guard(env, 'stale', `EXISTS(SELECT 1 FROM gk_work_orders WHERE id=? AND assignee_id=? AND checklist_revision_id=? AND status IN ${OPEN})`, id, actor.id, order.checklist_revision_id),
      ...touch(env, order), ...plan.statements,
      stmt(env, "INSERT INTO gk_api_writes(actor_id,key_hash,action,fingerprint,role,state,result_json,created_at) VALUES(?,?,?,?,?,'completed',?,?)",
        actor.id, keyHash, ACTION, fingerprint, actor.role, JSON.stringify(receipt), now()),
    ], plan.audits)
    return { ...receipt, replayed: false }
  } catch (error) {
    // A concurrent copy can win the guarded transaction. An interrupted response
    // can also leave its receipt committed. Neither case repeats the effects.
    const kept = await readReceipt()
    if (kept) return kept
    throw error
  }
}
