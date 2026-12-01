import type { Bindings } from '../auth.server'
import { capabilitySql, requireCapability, type Actor } from './actor'
import { all, commit, guard, insist, newId, now, one, sha256Hex, stmt } from './core'
import { Input } from './input'
import { fromMilli, toMilli } from './quantity'
import { cents } from './valuation'

const invoiceFields = ['part', 'vendorSku', 'quantity', 'unit', 'unitPrice'] as const
type BillLine = { part: string; vendorSku: string; quantity: string; unit: string; unitPriceCents: number }
type BillSnapshot = { salesTaxCents: number; freightCents: number; lines: BillLine[] }
type BillSummary = { id: string; invoice_reference: string; created_at: number; supplier: string; buyer: string }
type SavedBill = Omit<BillSummary, 'id'> & {
  snapshot: string; source_name: string | null; source_sha256: string | null
  order_id: string | null; order_number: number | null; revision: number | null
}

export async function saveBillDraft(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'site.manage')
  insist(!actor.service, 'forbidden', 403)
  const supplier = input.text('supplier'), reference = input.text('reference')
  const revision = input.text('revisionId', { optional: true })
  const columns = Object.fromEntries(invoiceFields.map(field => [field, input.list(field, { keepEmpty: true })]))
  insist(columns.part.length > 0 && columns.part.length <= 50 &&
    invoiceFields.every(field => columns[field].length === columns.part.length), 'invalid_bill_lines')
  const lines = columns.part.map((_, index) => {
    const [part, vendorSku, quantity, unit, price] = invoiceFields.map(field => columns[field][index])
    insist(part && part.length <= 100 && vendorSku.length <= 160 && unit && unit.length <= 20, 'invalid_bill_line')
    const unitPriceCents = cents(Input.of({ unitPrice: price }), 'unitPrice')
    insist(unitPriceCents !== null, 'missing_unitPrice')
    return { part, vendorSku, quantity: fromMilli(toMilli(quantity)), unit, unitPriceCents }
  })
  const salesTaxCents = cents(input, 'salesTax'), freightCents = cents(input, 'freight')
  insist(salesTaxCents !== null && freightCents !== null, 'missing_bill_charges')
  const snapshot: BillSnapshot = { salesTaxCents, freightCents, lines }
  const source = await input.file('invoiceSource', { optional: true, maxBytes: 1_500_000 })
  const digest = source ? await sha256Hex(source.bytes) : null
  const id = newId(), capability = capabilitySql(actor.sessionId, 'site.manage')
  await commit(env, [
    guard(env, 'forbidden', capability.sql, ...capability.params),
    guard(env, 'supplier_not_active', 'EXISTS(SELECT 1 FROM gk_suppliers WHERE id=? AND active=1)', supplier),
    ...(revision ? [guard(env, 'bill_supplier_mismatch', "EXISTS(SELECT 1 FROM gk_purchase_revisions WHERE id=? AND json_extract(snapshot,'$.supplier.id')=?)", revision, supplier)] : []),
    guard(env, 'bill_reference_exists', 'NOT EXISTS(SELECT 1 FROM gk_supplier_bill_drafts WHERE supplier_id=? AND invoice_reference=? COLLATE NOCASE)', supplier, reference),
    guard(env, 'bill_part_unavailable', `NOT EXISTS(SELECT 1 FROM json_each(?) picked WHERE NOT EXISTS(
      SELECT 1 FROM gk_parts p WHERE p.id=picked.value AND NOT EXISTS(SELECT 1 FROM gk_part_canonical c WHERE c.part_id=p.id)))`,
      JSON.stringify([...new Set(lines.map(line => line.part))])),
    stmt(env, 'INSERT INTO gk_supplier_bill_drafts VALUES (?,?,?,?,?,?,?,?,?,?)', id, supplier, revision || null, reference,
      JSON.stringify(snapshot), source?.filename ?? null, digest, source?.bytes ?? null, actor.id, now()),
  ], { actor: actor.id, action: 'bill.draft', subject: id, detail: { supplier, reference, revision: revision || null, sourceSha256: digest } })
  return { id }
}

const billSummary = `SELECT b.id,b.invoice_reference,b.created_at,s.name AS supplier,m.name AS buyer
  FROM gk_supplier_bill_drafts b JOIN gk_suppliers s ON s.id=b.supplier_id JOIN gk_members m ON m.id=b.created_by`

export async function billDrafts(env: Bindings) {
  return all<BillSummary>(env, billSummary + ' ORDER BY b.created_at DESC,b.id DESC')
}

export async function billDraft(env: Bindings, id: string) {
  const row = await one<SavedBill>(env, `SELECT b.invoice_reference,b.created_at,s.name AS supplier,m.name AS buyer,
    b.snapshot,b.source_name,b.source_sha256,r.order_id,r.revision,p.number AS order_number
    FROM gk_supplier_bill_drafts b JOIN gk_suppliers s ON s.id=b.supplier_id JOIN gk_members m ON m.id=b.created_by
    LEFT JOIN gk_purchase_revisions r ON r.id=b.purchase_revision_id
    LEFT JOIN gk_purchase_orders p ON p.id=r.order_id WHERE b.id=?`, id)
  insist(row, 'bill_draft_not_found', 404)
  const { snapshot: stored, ...summary } = row
  const snapshot: BillSnapshot = JSON.parse(stored)
  const partNames = new Map((await all(env, 'SELECT id,number,name FROM gk_parts WHERE id IN (SELECT value FROM json_each(?))',
    JSON.stringify(snapshot.lines.map(line => line.part)))).map(part => [part.id, `${part.number} · ${part.name}`]))
  return { ...summary, ...snapshot, lines: snapshot.lines.map(line => ({ ...line, partName: partNames.get(line.part) || line.part })) }
}

export async function billSource(env: Bindings, id: string) {
  const row = await one(env, 'SELECT source_name,source_bytes FROM gk_supplier_bill_drafts WHERE id=? AND source_bytes IS NOT NULL', id)
  insist(row, 'bill_source_not_found', 404)
  return new Response(new Uint8Array(row.source_bytes), { headers: {
    'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${row.source_name.replace(/[^\w. -]/g, '_')}"`,
    'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
  } })
}
