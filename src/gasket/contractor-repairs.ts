// BUY-007: approve an exact repair scope and independently match its invoice.
import type { Bindings } from '../auth.server'
import { can, capabilitySql, requireCapability, type Actor, type Capability } from './actor'
import { all, commit, guard, insist, newId, now, one, stmt, type Row } from './core'
import { addDays, isDate, isLocalTime, localNow, zonedInstant } from './dates'
import type { Input } from './input'
import { contractorInvoiceStatements } from './labor'
import { laborMoney } from './labor-records'
import { didWork } from './review'

export const ACTIVE_REPAIR_WORK = "('open','in_progress','returned','submitted')"
const scopes = `SELECT r.*,w.number AS work_number,w.title AS work_title,w.status AS work_status,
  g.id AS grant_id,g.issued_by,g.expires_at,g.delivery,g.session_hash IS NOT NULL AS redeemed
  FROM gk_contractor_repairs r JOIN gk_work_orders w ON w.id=r.work_order_id
  LEFT JOIN gk_contractor_repair_grants g ON g.repair_id=r.id`

export const maySeeRepairs = (actor: Actor) => !actor.service && (can(actor, 'work.assign') || can(actor, 'work.review'))
export const repairByWork = (env: Bindings, work: string) => one(env, `${scopes} WHERE r.work_order_id=?`, work)
export const repairQueue = (env: Bindings) => all(env, `${scopes} ORDER BY (r.state='accepted'),r.approved_at DESC,r.id`)
export const repairSubmissions = (env: Bindings, repair: string) => all(env, `SELECT id,revision,submitted_at,evidence,minutes,materials,reference,cents,filename,sha256
  FROM gk_contractor_repair_submissions WHERE repair_id=? ORDER BY revision DESC`, repair)

export function repairAuthority(env: Bindings, actor: Actor, capability: Capability) {
  insist(!actor.service, 'forbidden', 403)
  requireCapability(actor, capability)
  const authority = capabilitySql(actor.sessionId, capability)
  return guard(env, 'stale', authority.sql, ...authority.params)
}

function localDeadline(actor: Actor, input: Input, name: string) {
  const wall = input.text(name, { max: 16 })
  insist(isLocalTime(wall), `invalid_${name}`)
  const instant = zonedInstant(actor.zone, wall)
  insist(localNow(actor.zone, instant) === wall, `invalid_${name}`)
  return instant
}

function throughDay(actor: Actor, input: Input, name: string) {
  const date = input.text(name, { max: 10 })
  insist(isDate(date), `invalid_${name}`)
  return zonedInstant(actor.zone, `${addDays(date, 1)}T00:00`)
}

export async function approveRepairQuote(env: Bindings, actor: Actor, input: Input) {
  const authority = repairAuthority(env, actor, 'work.assign')
  const work = input.text('workOrder', { max: 100 }), supplierId = input.text('supplier', { max: 100 })
  const supplier = await one(env, 'SELECT name,email,revision FROM gk_suppliers WHERE id=? AND active=1', supplierId)
  insist(supplier, 'supplier_inactive', 409)
  const order = await one(env, `SELECT w.id,w.version FROM gk_work_orders w JOIN gk_assets a ON a.id=w.asset_id
    WHERE w.id=? AND w.status IN ${ACTIVE_REPAIR_WORK} AND a.retired_at IS NULL`, work)
  insist(order, 'active_asset_work_required', 409)
  const quote = input.text('quote', { max: 100 }), cents = laborMoney(input)
  insist(cents > 0, 'invalid_amount')
  const scope = input.text('scope', { max: 2000 }), terms = input.text('terms', { max: 2000 })
  const starts = localDeadline(actor, input, 'accessStarts'), ends = localDeadline(actor, input, 'accessEnds')
  const qualification = throughDay(actor, input, 'qualificationExpires'), insurance = throughDay(actor, input, 'insuranceExpires')
  const instant = now(), id = newId()
  insist(ends > instant && ends > starts, 'invalid_access_window')
  insist(qualification >= ends, 'contractor_qualification_expired', 409)
  insist(insurance >= ends, 'contractor_insurance_expired', 409)
  const recipient = supplier.email.toLowerCase()
  await commit(env, [authority,
    guard(env, 'stale', `EXISTS(SELECT 1 FROM gk_work_orders w JOIN gk_assets a ON a.id=w.asset_id
      WHERE w.id=? AND w.version=? AND w.status IN ${ACTIVE_REPAIR_WORK} AND a.retired_at IS NULL)
      AND EXISTS(SELECT 1 FROM gk_suppliers WHERE id=? AND active=1 AND revision=?)`, work, order.version, supplierId, supplier.revision),
    guard(env, 'contractor_recipient_is_member', 'NOT EXISTS(SELECT 1 FROM gk_members WHERE lower(email)=?)', recipient),
    guard(env, 'external_repair_exists', 'NOT EXISTS(SELECT 1 FROM gk_contractor_repairs WHERE work_order_id=?)', work),
    guard(env, 'invoice_already_recorded', 'NOT EXISTS(SELECT 1 FROM gk_contractor_invoices WHERE work_order_id=? AND contractor=?)', work, supplier.name),
    stmt(env, `INSERT INTO gk_contractor_repairs(id,work_order_id,supplier_id,contractor,recipient,quote_reference,quoted_cents,
      scope,terms,qualification_until,insurance_until,access_starts,access_ends,approved_by,approved_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, work, supplierId, supplier.name, recipient, quote, cents, scope, terms, qualification, insurance, starts, ends, actor.id, instant),
  ], { actor: actor.id, action: 'contractor.quote', subject: work, detail: { repair: id, supplier: supplierId, quote, cents } })
  return { id, revision: 1 }
}

export async function reviewRepair(env: Bindings, actor: Actor, input: Input) {
  const authority = repairAuthority(env, actor, 'work.review')
  const work = input.text('workOrder', { max: 100 }), repair = await repairByWork(env, work)
  insist(repair, 'external_repair_not_found', 404)
  const revision = input.integer('revision', { min: 1 })!
  insist(repair.state === 'submitted' && repair.revision === revision, 'stale', 409)
  const decision = input.text('decision', { max: 10 })
  insist(['accept', 'return'].includes(decision), 'invalid_decision')
  const accepting = decision === 'accept', reason = input.text('reason', { max: 1000, optional: accepting })
  const order = (await one(env, 'SELECT status,version,created_by,assignee_id FROM gk_work_orders WHERE id=?', work))!
  insist(order.status !== 'cancelled', 'work_order_not_open', 409)
  const independent = `NOT EXISTS(SELECT 1 FROM gk_audit WHERE actor=? AND subject=? AND action='contractor.grant')
    AND NOT EXISTS(SELECT 1 FROM gk_contractor_repair_submissions WHERE repair_id=? AND submitting_member=?)`
  const independence = [actor.id, work, repair.id, actor.id]
  insist(repair.approved_by !== actor.id && order.created_by !== actor.id && order.assignee_id !== actor.id
    && !await didWork(env, work, actor.id) && await one(env, `SELECT 1 WHERE ${independent}`, ...independence), 'own_work', 403)
  const submission = await one(env, `SELECT id,evidence,filename,minutes,materials,reference,cents FROM gk_contractor_repair_submissions
    WHERE repair_id=? AND revision=?`, repair.id, revision)
  insist(submission, 'stale', 409)
  const id = accepting ? newId() : null
  const statements = [
    authority,
    guard(env, 'stale', `EXISTS(SELECT 1 FROM gk_contractor_repairs WHERE id=? AND revision=? AND state='submitted')
      AND EXISTS(SELECT 1 FROM gk_work_orders WHERE id=? AND version=?) AND ${independent}`, repair.id, revision, work, order.version, ...independence),
  ]
  if (id) {
    insist((submission.evidence || submission.filename) && submission.minutes !== null && submission.materials
      && submission.reference && submission.cents !== null, 'contractor_evidence_incomplete', 409)
    insist(submission.cents === repair.quoted_cents, 'contractor_invoice_mismatch', 409)
    statements.push(...contractorInvoiceStatements(env, actor, {
      id, work, contractor: repair.contractor, reference: submission.reference, cents: submission.cents,
      minutes: submission.minutes, note: `External repair · approved quote ${repair.quote_reference}`,
    }), stmt(env, 'DELETE FROM gk_contractor_repair_grants WHERE repair_id=?', repair.id))
  }
  const state = id ? 'accepted' : 'returned'
  statements.push(stmt(env, 'UPDATE gk_contractor_repairs SET state=?,revision=revision+1,return_reason=?,invoice_id=? WHERE id=?', state, id ? null : reason, id, repair.id))
  await commit(env, statements, {
    actor: actor.id, action: id ? 'contractor.accept' : 'contractor.return', subject: work,
    detail: { repair: repair.id, submission: submission.id, ...(id ? { invoice: id, quote: repair.quote_reference } : { reason }) },
  })
  return { id: repair.id, state, revision: revision + 1, invoice: id }
}

export async function repairEvidenceFile(env: Bindings, id: string, repair?: string) {
  const file = await one<Row>(env, `SELECT filename,media_type,bytes FROM gk_contractor_repair_submissions
    WHERE id=? AND filename IS NOT NULL${repair ? ' AND repair_id=?' : ''}`, id, ...(repair ? [repair] : []))
  insist(file, 'attachment_not_found', 404)
  return new Response(new Uint8Array(file.bytes), { headers: {
    'content-type': file.media_type, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.filename).replace(/'/g, '%27')}`,
    'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
  } })
}
