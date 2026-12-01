import type { Bindings } from '../auth.server'
import { can, capabilitySql, requireCapability, type Actor } from './actor'
import { cell } from './audit'
import { all, commit, guard, insist, newId, now, one, sha256Hex, stmt, type Row } from './core'
import { isDate, today } from './dates'
import { Input } from './input'
import { fromMilli, toMilli } from './quantity'
import { allocate, portion, safeCents } from './receipt-stock'
import { cents } from './valuation'

interface InvoiceLine {
  line: number
  quantity: number
  unitPrice: number
  tax: number
  extended: number
  freight: number
}
interface MatchLine {
  line: number
  description: string
  unit: string
  ordered: number
  received: number
  approvedPrice: number
  receiptPrice: number | null
  approvedTax: number
  receiptTax: number
  invoice: InvoiceLine | null
  differences: string[]
}
interface BillSnapshot {
  lines: MatchLine[]
  freight: number
  approvedFreight: number
  receiptFreight: number
  freightMismatch: boolean
  total: number
}
interface Credit {
  id: string
  receiptLine: string
  line: number
  quantity: number
  amount: number
  tax: number
  freight: number
  at: number
  date: string
  reason: string
}
interface BillRow {
  id: string
  receipt_id: string
  invoice_number: string
  invoice_date: string
  snapshot: string
  has_discrepancies: number
  created_by: string
  created_at: number
  order_id: string
  external_id: string
  revision_id: string
  revision: number
  purchase_snapshot: string
  order_number: number
  recorder: string
  approved_by: string | null
  approved_at: number | null
  approval_reason: string | null
  approver: string | null
}

export const canReadBills = (actor: Actor) => !actor.service && (can(actor, 'site.manage') || can(actor, 'work.review'))

function requireBillWrite(actor: Actor, capability: 'site.manage' | 'work.review') {
  insist(!actor.service, 'forbidden', 403)
  requireCapability(actor, capability)
}

function billAuthority(env: Bindings, actor: Actor, capability: 'site.manage' | 'work.review') {
  const check = capabilitySql(actor.sessionId, capability)
  return guard(env, 'stale', check.sql, ...check.params)
}

function readInvoiceLines(input: Input, count: number): InvoiceLine[] {
  let raw: unknown
  if (input.has('lines')) raw = input.json('lines')
  else {
    const [indices, quantities, prices, taxes] = ['line', 'quantity', 'unitPrice', 'salesTax'].map(field => input.list(field, { keepEmpty: true }))
    insist(indices.length <= count && [quantities, prices, taxes].every(values => values.length === indices.length), 'invalid_bill_lines')
    raw = indices.flatMap((line, index) => {
      const [quantity, unitPrice, salesTax] = [quantities[index], prices[index], taxes[index]]
      return quantity || unitPrice || salesTax ? [{ line, quantity, unitPrice, salesTax }] : []
    })
  }
  insist(Array.isArray(raw) && raw.length > 0 && raw.length <= count, 'invalid_bill_lines')
  const lines = raw.map(value => {
    insist(value && typeof value === 'object' && !Array.isArray(value), 'invalid_bill_line')
    const row = Input.of(value)
    const line = row.integer('line', { max: count - 1 })!
    const quantity = toMilli(row.text('quantity', { max: 20 }))
    const unitPrice = cents(row, 'unitPrice'), tax = cents(row, 'salesTax')
    insist(unitPrice !== null && tax !== null, 'bill_line_price_and_tax_required')
    return { line, quantity, unitPrice, tax, extended: safeCents((BigInt(unitPrice) * BigInt(quantity) + 500n) / 1000n), freight: 0 }
  }).sort((a, b) => a.line - b.line)
  insist(new Set(lines.map(line => line.line)).size === lines.length, 'duplicate_bill_line')
  return lines
}

// Differences of rounded cumulative shares split an authorized cent once.
// Replacement deliveries start another allocation cycle after the ordered quantity.
function deliveryShare(amount: number, delivered: number, earlier: number, ordered: number) {
  const start = earlier % ordered
  const first = Math.min(delivered, ordered - start)
  return portion(amount, start + first, ordered) - portion(amount, start, ordered)
    + portion(amount, delivered - first, ordered)
}

function compareDelivery(facts: Row, delivered: Row[], earlier: Row[], invoice: InvoiceLine[], freight: number, receiptFreight: number): BillSnapshot {
  const approvedValues = facts.lines.map((line: Row) => line.extendedCents)
  const approvedWeights = approvedValues.some(Boolean) ? approvedValues : facts.lines.map((line: Row) => line.quantityMilli)
  const approvedTaxes = allocate(facts.salesTaxCents, approvedWeights), approvedFreights = allocate(facts.freightCents, approvedWeights)
  const deliveredByLine = new Map(delivered.map(row => [row.line_index, row]))
  const earlierByLine = new Map(earlier.map(row => [row.line_index, row.quantity]))
  const invoiceByLine = new Map(invoice.map(row => [row.line, row]))
  const priced = invoice.some(line => line.extended)
  const freightShares = allocate(freight, invoice.map(row => priced ? row.extended : row.quantity))
  invoice.forEach((row, index) => { row.freight = freightShares[index] })

  let approvedFreight = 0
  const lines: MatchLine[] = facts.lines.flatMap((po: Row, line: number) => {
    const delivery = deliveredByLine.get(line), billed = invoiceByLine.get(line) ?? null
    if (!delivery && !billed) return []
    const received = delivery?.quantity ?? 0, receiptTax = delivery?.tax ?? 0
    const receiptPrice = delivery?.unit_price ?? null, priorQuantity = earlierByLine.get(line) ?? 0
    const approvedTax = deliveryShare(approvedTaxes[line], received, priorQuantity, po.quantityMilli)
    approvedFreight += deliveryShare(approvedFreights[line], received, priorQuantity, po.quantityMilli)
    const differences = []
    if ((billed?.quantity ?? 0) !== received) differences.push('Quantity')
    if (billed && (billed.unitPrice !== po.unitPriceCents || (receiptPrice !== null && billed.unitPrice !== receiptPrice))) differences.push('Unit price')
    if ((billed?.tax ?? 0) !== receiptTax || (billed?.tax ?? 0) !== approvedTax) differences.push('Sales tax')
    return [{ line, description: po.description, unit: po.unit, ordered: po.quantityMilli, received, approvedPrice: po.unitPriceCents, receiptPrice, approvedTax, receiptTax, invoice: billed, differences }]
  })
  const total = safeCents(invoice.reduce((sum, line) => sum + BigInt(line.extended) + BigInt(line.tax), BigInt(freight)))
  return { lines, freight, approvedFreight, receiptFreight, freightMismatch: freight !== approvedFreight || freight !== receiptFreight, total }
}

export async function recordSupplierBill(env: Bindings, actor: Actor, input: Input) {
  requireBillWrite(actor, 'site.manage')
  insist(!input.has('currency') || input.text('currency') === 'USD', 'usd_only')
  const receiptId = input.text('receipt'), invoiceNumber = input.text('invoiceNumber'), invoiceDate = input.text('invoiceDate', { max: 10 })
  insist(isDate(invoiceDate), 'invalid_invoice_date')
  const receipt = await one(env, `SELECT r.*,v.snapshot FROM gk_receipts r JOIN gk_purchase_revisions v ON v.id=r.revision_id
    JOIN gk_purchase_approvals a ON a.revision_id=v.id WHERE r.id=?`, receiptId)
  insist(receipt, 'approved_receipt_not_found', 404)
  const facts = JSON.parse(receipt.snapshot), lines = readInvoiceLines(input, facts.lines.length), freight = cents(input, 'freight') ?? 0
  const fingerprint = await sha256Hex(JSON.stringify({ receiptId, invoiceNumber, invoiceDate, lines, freight }))
  const findExisting = () => one(env, `SELECT id,fingerprint FROM gk_supplier_bills
    WHERE receipt_id=? OR (supplier_id=? AND invoice_number=?) LIMIT 1`, receiptId, receipt.supplier_id, invoiceNumber)
  const replay = (row: Row) => {
    insist(row.fingerprint === fingerprint, 'supplier_bill_identity_conflict', 409)
    return { id: receipt.order_id, bill: row.id, replayed: true }
  }
  const existing = await findExisting()
  if (existing) return replay(existing)
  const [delivered, earlier] = await Promise.all([
    all(env, `SELECT line_index,SUM(quantity_milli) AS quantity,SUM(tax_cents) AS tax,MIN(unit_price_cents) AS unit_price
      FROM gk_receipt_lines WHERE receipt_id=? GROUP BY line_index`, receiptId),
    all(env, `SELECT l.line_index,SUM(l.quantity_milli) AS quantity FROM gk_receipt_lines l JOIN gk_receipts r ON r.id=l.receipt_id
      WHERE r.order_id=? AND r.revision_id=? AND r.seq<? GROUP BY l.line_index`, receipt.order_id, receipt.revision_id, receipt.seq),
  ])
  const snapshot = compareDelivery(facts, delivered, earlier, lines, freight, receipt.freight_cents)
  const hasDiscrepancies = snapshot.freightMismatch || snapshot.lines.some(line => line.differences.length > 0)
  const id = newId()
  try {
    await commit(env, [billAuthority(env, actor, 'site.manage'),
      stmt(env, `INSERT INTO gk_supplier_bills
        (id,receipt_id,supplier_id,invoice_number,invoice_date,fingerprint,snapshot,has_discrepancies,created_by,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`, id, receiptId, receipt.supplier_id, invoiceNumber, invoiceDate, fingerprint, JSON.stringify(snapshot), Number(hasDiscrepancies), actor.id, now())],
    { actor: actor.id, action: 'bill.record', subject: receipt.order_id, detail: { bill: id, receipt: receiptId, revisionId: receipt.revision_id, invoiceNumber, hasDiscrepancies, totalCents: snapshot.total } })
  } catch (error) {
    const concurrent = await findExisting()
    if (concurrent) return replay(concurrent)
    throw error
  }
  return { id: receipt.order_id, bill: id, replayed: false }
}

export async function approveSupplierBill(env: Bindings, actor: Actor, input: Input) {
  requireBillWrite(actor, 'work.review')
  const id = input.text('bill'), reason = input.text('reason', { max: 2000 })
  const bill = await one(env, 'SELECT b.*,r.order_id FROM gk_supplier_bills b JOIN gk_receipts r ON r.id=b.receipt_id WHERE b.id=?', id)
  insist(bill, 'supplier_bill_not_found', 404)
  insist(bill.created_by !== actor.id, 'independent_approval_required', 403)
  insist(bill.has_discrepancies, 'bill_already_matched', 409)
  await commit(env, [billAuthority(env, actor, 'work.review'),
    guard(env, 'bill_already_approved', 'NOT EXISTS(SELECT 1 FROM gk_supplier_bill_approvals WHERE bill_id=?)', id),
    stmt(env, 'INSERT INTO gk_supplier_bill_approvals(bill_id,approved_by,approved_at,reason) VALUES (?,?,?,?)', id, actor.id, now(), reason)],
  { actor: actor.id, action: 'bill.approve', subject: bill.order_id, detail: { bill: id, receipt: bill.receipt_id, reason } })
  return { id: bill.order_id, bill: id }
}

const BILL_ROWS = `SELECT b.id,b.receipt_id,b.invoice_number,b.invoice_date,b.snapshot,b.has_discrepancies,b.created_by,b.created_at,
 r.order_id,r.external_id,v.id AS revision_id,v.revision,v.snapshot AS purchase_snapshot,p.number AS order_number,
 m.name AS recorder,a.approved_by,a.approved_at,a.reason AS approval_reason,reviewer.name AS approver
 FROM gk_supplier_bills b JOIN gk_members m ON m.id=b.created_by
 JOIN gk_receipts r ON r.id=b.receipt_id JOIN gk_purchase_orders p ON p.id=r.order_id
 JOIN gk_purchase_revisions v ON v.id=r.revision_id LEFT JOIN gk_supplier_bill_approvals a ON a.bill_id=b.id
 LEFT JOIN gk_members reviewer ON reviewer.id=a.approved_by`

const RETURNS = `SELECT e.id,e.at,e.returned_on,e.reason,e.quantity_milli,l.id AS receipt_line,l.receipt_id,l.line_index
 FROM gk_receipt_events e JOIN gk_receipt_lines l ON l.id=e.receipt_line_id
 JOIN gk_receipts r ON r.id=l.receipt_id WHERE e.kind='return'`

// Apply returns in recorded order, capped by the invoice quantity. Differences
// of cumulative rounded shares preserve every invoiced cent on a full return.
function billDetails(row: BillRow, returns: Row[]) {
  const { snapshot, purchase_snapshot: purchaseSnapshot, ...bill } = row
  const match: BillSnapshot = JSON.parse(snapshot), facts = JSON.parse(purchaseSnapshot)
  const invoice = new Map(match.lines.map(line => [line.line, line.invoice]))
  const credited = new Map<number, number>()
  const credits: Credit[] = []
  for (const event of returns) {
    const line = invoice.get(event.line_index)
    if (!line) continue
    const previous = credited.get(line.line) ?? 0
    const cumulative = Math.min(line.quantity, previous + event.quantity_milli)
    if (cumulative === previous) continue
    const share = (amount: number) => portion(amount, cumulative, line.quantity) - portion(amount, previous, line.quantity)
    credits.push({ id: event.id, receiptLine: event.receipt_line, line: line.line, quantity: cumulative - previous,
      amount: share(line.extended), tax: share(line.tax), freight: share(line.freight), at: event.at,
      date: event.returned_on ?? today('UTC', event.at), reason: event.reason })
    credited.set(line.line, cumulative)
  }
  return { ...bill, match, credits, approved: !bill.has_discrepancies || Boolean(bill.approved_by),
    supplier: { id: facts.supplier.id, name: facts.supplier.name }, costCenter: facts.costCenter, work: facts.work, asset: facts.asset }
}

export async function purchaseBills(env: Bindings, actor: Actor, orderId: string) {
  insist(canReadBills(actor), 'forbidden', 403)
  const [order, rows, events] = await Promise.all([
    one(env, 'SELECT id FROM gk_purchase_orders WHERE id=?', orderId),
    all<BillRow>(env, `${BILL_ROWS} WHERE r.order_id=? ORDER BY r.seq`, orderId),
    all(env, `${RETURNS} AND r.order_id=? ORDER BY e.seq`, orderId),
  ])
  insist(order, 'purchase_order_not_found', 404)
  const returns = new Map<string, Row[]>()
  for (const event of events) {
    const group = returns.get(event.receipt_id) ?? []
    group.push(event)
    returns.set(event.receipt_id, group)
  }
  return rows.map(row => billDetails(row, returns.get(row.receipt_id) ?? []))
}

export async function supplierBillCsv(env: Bindings, actor: Actor, id: string) {
  insist(canReadBills(actor), 'forbidden', 403)
  const row = await one<BillRow>(env, `${BILL_ROWS} WHERE b.id=?`, id)
  insist(row, 'supplier_bill_not_found', 404)
  insist(!row.has_discrepancies || row.approved_by, 'bill_approval_required', 409)
  const bill = billDetails(row, await all(env, `${RETURNS} AND l.receipt_id=? ORDER BY e.seq`, row.receipt_id))
  const allocation = [bill.supplier.id, bill.supplier.name, `PO-${bill.order_number}`, bill.revision, bill.revision_id, bill.receipt_id, bill.external_id,
    bill.costCenter.id, bill.costCenter.code, bill.asset?.id, bill.asset?.tag, bill.work?.id, bill.work?.number, 'USD']
  const rows: unknown[][] = [['Type', 'Document ID', 'Linked bill ID', 'Supplier invoice', 'Date', 'Supplier ID', 'Supplier', 'PO', 'Revision', 'Revision ID',
    'Receipt ID', 'Delivery reference', 'Cost center ID', 'Cost center', 'Asset ID', 'Asset', 'Work order ID', 'Work order', 'Currency',
    'PO line', 'Description', 'Unit', 'Quantity', 'Unit price cents', 'Line amount cents', 'Sales tax cents', 'Freight cents', 'Total cents', 'Receipt line ID', 'Return reason']]
  const lines = new Map(bill.match.lines.map(line => [line.line, line]))
  for (const line of bill.match.lines) {
    const billed = line.invoice
    if (!billed) continue
    rows.push(['Bill', id, '', bill.invoice_number, bill.invoice_date, ...allocation, line.line + 1, line.description, line.unit,
      Number(fromMilli(billed.quantity)), billed.unitPrice, billed.extended, billed.tax, billed.freight, billed.extended + billed.tax + billed.freight, '', ''])
  }
  for (const credit of bill.credits) {
    const line = lines.get(credit.line)!
    rows.push(['Credit', credit.id, id, bill.invoice_number, credit.date, ...allocation, credit.line + 1, line.description, line.unit,
      Number(fromMilli(-credit.quantity)), line.invoice!.unitPrice, -credit.amount, -credit.tax, -credit.freight, -(credit.amount + credit.tax + credit.freight),
      credit.receiptLine, credit.reason])
  }
  const csv = rows.map(line => line.map(value => typeof value === 'number' ? String(value) : cell(value)).join(',')).join('\r\n') + '\r\n'
  return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="supplier-bill-${id}.csv"`,
    'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } })
}
