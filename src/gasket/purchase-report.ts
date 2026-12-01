// BUY-003: obligations and explicit exceptions; no inferred bill or actual spend.
import type { Bindings } from '../auth.server'
import { requireCapability, type Actor } from './actor'
import { cell } from './audit'
import { all, insist, now, one } from './core'
import { daysBetween, isDate, today as siteDay } from './dates'
import { currentPolicySql } from './purchase-policy'
import { SUBMITTED } from './vendor-follow-up'

export async function spendReport(env:Bindings,actor:Actor) {
  requireCapability(actor,'work.review')
  const [policies,commitments,emergencies,releases,excluded,drafts,audit]=await Promise.all([
    all(env,`SELECT v.*,c.code AS cost_center_code,c.name AS cost_center_name ${currentPolicySql} LEFT JOIN gk_cost_centers c ON c.id=v.cost_center_id ORDER BY v.from_on,v.id`),
    all(env,`SELECT c.*,r.order_id,r.revision,p.number FROM gk_live_purchase_commitments c JOIN gk_purchase_revisions r ON r.id=c.revision_id JOIN gk_purchase_orders p ON p.id=r.order_id ORDER BY c.booked_on,c.revision_id`),
    all(env,`SELECT e.*,r.order_id,r.revision,p.number,m.name AS approver FROM gk_purchase_emergency_overrides e JOIN gk_purchase_revisions r ON r.id=e.revision_id JOIN gk_purchase_orders p ON p.id=r.order_id JOIN gk_members m ON m.id=e.approved_by ORDER BY e.confirmed_at,e.id`),
    all(env,`SELECT x.*,c.amount_cents,r.order_id,r.revision,p.number,m.name AS releaser FROM gk_purchase_commitment_releases x JOIN gk_purchase_commitments c ON c.revision_id=x.revision_id JOIN gk_purchase_revisions r ON r.id=x.revision_id JOIN gk_purchase_orders p ON p.id=r.order_id JOIN gk_members m ON m.id=x.released_by ORDER BY x.released_at,x.id`),
    all(env,`SELECT c.revision_id,c.amount_cents,c.booked_on,r.order_id,r.revision,p.number,CASE WHEN x.id IS NOT NULL THEN 'released' ELSE 'superseded_unsent' END AS exclusion FROM gk_purchase_commitments c JOIN gk_purchase_revisions r ON r.id=c.revision_id JOIN gk_purchase_orders p ON p.id=r.order_id LEFT JOIN gk_purchase_commitment_releases x ON x.revision_id=c.revision_id WHERE NOT EXISTS(SELECT 1 FROM gk_live_purchase_commitments live WHERE live.revision_id=c.revision_id) ORDER BY c.booked_on,c.revision_id`),
    all(env,`SELECT p.id,p.number,r.id AS revision_id,r.revision,json_extract(r.snapshot,'$.commitmentCents') AS commitment_cents FROM gk_purchase_orders p JOIN gk_purchase_revisions r ON r.order_id=p.id AND r.revision=p.current_revision LEFT JOIN gk_purchase_approvals a ON a.revision_id=r.id WHERE a.id IS NULL ORDER BY p.number`),
    one(env,'SELECT COALESCE(MAX(seq),0) AS sequence FROM gk_audit'),
  ])
  return {computedAt:now(),sourceRevision:audit.sequence,currency:'USD',budgets:policies.map(policy=>{
    const sources=commitments.filter(row=>row.booked_on>=policy.from_on&&row.booked_on<=policy.to_on&&(!policy.cost_center_id||row.cost_center_id===policy.cost_center_id))
    const committedCents=sources.reduce((sum,row)=>sum+row.amount_cents,0)
    return {...policy,budgetCents:policy.budget_cents,committedCents,remainingCents:policy.budget_cents-committedCents,overrunCents:Math.max(0,committedCents-policy.budget_cents),sources:sources.map(row=>({revisionId:row.revision_id,order:row.order_id,number:row.number,revision:row.revision,amountCents:row.amount_cents,bookedOn:row.booked_on,sourceDoor:`/api/gasket/purchase-orders/${row.order_id}`}))}
  }),commitments,excludedCommitments:excluded,draftsWithoutCompletedAuthority:drafts,emergencies:emergencies.map(row=>({...row,budgetImpact:JSON.parse(row.budget_impact)})),releases,
    policy:'Commitments are approved current revisions and retained sent revisions, each once, less explicit independent releases. Unsent superseded revisions cease to be obligations. Booking uses the original authorization day in the site time zone. No receipts, bills or posted actuals are inferred.'}
}

interface ReceiptSource {
  supplier_id: string
  vendor: string
  order_id: string
  number: number
  revision: number
  promised_on: string
  submitted_at: number | null
  receipt_id: string
  external_id: string
  created_at: number
  line_id: string
  line_index: number
  bin: string
  lot: string
  serial: string
  quarantined: number
  returned: number
}

interface ScorecardReceipt {
  vendorOnOrder: string
  orderNumber: number
  orderUrl: string
  revision: number
  receiptUrl: string
  reference: string
  receivedOn: string
  promisedOn: string
  submittedOn: string | null
  leadDays: number | null
  lateDays: number
  flagged: { id: string; url: string; label: string; quarantined: boolean; returned: boolean }[]
}

export async function vendorScorecard(env: Bindings, actor: Actor, url: URL) {
  requireCapability(actor, 'board.read')
  const month = url.searchParams.get('month') ?? actor.today.slice(0, 7)
  const firstDay = `${month}-01`
  insist(isDate(firstDay), 'invalid_scorecard_month')
  const start = new Date(`${firstDay}T00:00:00Z`), next = new Date(start)
  next.setUTCMonth(next.getUTCMonth() + 1)
  const dayMs = 86_400_000
  // Bound the query in UTC, then check the exact site-local receipt date.
  const sources = await all<ReceiptSource>(env, `SELECT r.supplier_id,json_extract(v.snapshot,'$.supplier.name') AS vendor,
    r.order_id,p.number,v.revision,json_extract(v.snapshot,'$.deliveryOn') AS promised_on,s.claimed_at AS submitted_at,
    r.id AS receipt_id,r.external_id,r.created_at,l.id AS line_id,l.line_index,l.bin,l.lot,l.serial,
    l.quarantine_milli>0 AS quarantined,
    EXISTS(SELECT 1 FROM gk_receipt_events e WHERE e.receipt_line_id=l.id AND e.kind='return') AS returned
    FROM gk_receipts r JOIN gk_receipt_lines l ON l.receipt_id=r.id
    JOIN gk_purchase_orders p ON p.id=r.order_id JOIN gk_purchase_revisions v ON v.id=r.revision_id
    LEFT JOIN gk_purchase_sends s ON s.revision_id=v.id AND s.state IN ${SUBMITTED} AND s.claimed_at<=r.created_at
    WHERE r.created_at>=? AND r.created_at<? ORDER BY r.supplier_id,r.created_at,r.seq,l.line_index,l.seq`,
  start.getTime() - dayMs, next.getTime() + dayMs)
  const byVendor = new Map<string, Map<string, ScorecardReceipt>>()
  for (const row of sources) {
    const receivedOn = siteDay(actor.zone, row.created_at)
    if (!receivedOn.startsWith(`${month}-`)) continue
    let receipts = byVendor.get(row.supplier_id)
    if (!receipts) byVendor.set(row.supplier_id, receipts = new Map())
    let receipt = receipts.get(row.receipt_id)
    const orderPath = `/app/purchase-orders/${row.order_id}`
    if (!receipt) {
      const submittedOn = row.submitted_at === null ? null : siteDay(actor.zone, row.submitted_at)
      receipt = {
        vendorOnOrder: row.vendor, orderNumber: row.number, revision: row.revision,
        orderUrl: `${orderPath}#purchase-revision-${row.revision}`,
        receiptUrl: `${orderPath}#receipt-${row.receipt_id}`, reference: row.external_id,
        receivedOn, promisedOn: row.promised_on, submittedOn,
        leadDays: submittedOn === null ? null : daysBetween(submittedOn, receivedOn),
        lateDays: Math.max(0, daysBetween(row.promised_on, receivedOn)), flagged: [],
      }
      receipts.set(row.receipt_id, receipt)
    }
    if (row.quarantined || row.returned) {
      const label = [`Line ${row.line_index + 1}`, row.bin, row.lot, row.serial].filter(Boolean).join(' · ')
      receipt.flagged.push({ id: row.line_id, url: `${orderPath}#receipt-line-${row.line_id}`, label, quarantined: Boolean(row.quarantined), returned: Boolean(row.returned) })
    }
  }
  const vendors = [...byVendor].map(([id, records]) => {
    const receipts = [...records.values()].map(receipt => ({
      ...receipt,
      quarantinedLines: receipt.flagged.filter(line => line.quarantined).length,
      returnedLines: receipt.flagged.filter(line => line.returned).length,
    }))
    const leadTimes = receipts.flatMap(receipt => receipt.leadDays === null ? [] : [receipt.leadDays])
    return {
      id, name: receipts.at(-1)!.vendorOnOrder, receipts,
      lateReceipts: receipts.filter(receipt => receipt.lateDays > 0).length,
      averageLeadDays: leadTimes.length ? (leadTimes.reduce((sum, days) => sum + days, 0) / leadTimes.length).toFixed(2) : null,
      leadSamples: leadTimes.length,
      quarantinedLines: receipts.reduce((sum, receipt) => sum + receipt.quarantinedLines, 0),
      returnedLines: receipts.reduce((sum, receipt) => sum + receipt.returnedLines, 0),
      flaggedLines: receipts.reduce((sum, receipt) => sum + receipt.flagged.length, 0),
    }
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  return { month, vendors }
}

export async function vendorScorecardCsv(env: Bindings, actor: Actor, url: URL) {
  const { month, vendors } = await vendorScorecard(env, actor, url)
  const columns = ['Month', 'Vendor ID', 'Vendor', 'PO', 'PO revision', 'Receipt', 'Received on', 'Promised on', 'Submitted on',
    'Lead days', 'Days late', 'Quarantined lines', 'Returned lines', 'Flagged lines',
    'Quarantined receipt line IDs', 'Returned receipt line IDs', 'Order URL', 'Receipt URL', 'Vendor on PO']
  const rows = vendors.flatMap(vendor => vendor.receipts.map(receipt => [
    month, vendor.id, vendor.name, `PO-${receipt.orderNumber}`, receipt.revision, receipt.reference,
    receipt.receivedOn, receipt.promisedOn, receipt.submittedOn, receipt.leadDays, receipt.lateDays,
    receipt.quarantinedLines, receipt.returnedLines, receipt.flagged.length,
    receipt.flagged.filter(line => line.quarantined).map(line => line.id).join(' '),
    receipt.flagged.filter(line => line.returned).map(line => line.id).join(' '),
    new URL(receipt.orderUrl, url).href, new URL(receipt.receiptUrl, url).href, receipt.vendorOnOrder,
  ]))
  return [columns, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n'
}
