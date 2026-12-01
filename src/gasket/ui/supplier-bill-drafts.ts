import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { usd } from '../bad-actors'
import { insist, one } from '../core'
import { showInstant } from '../dates'
import { partList } from '../parts'
import { billDraft, billDrafts } from '../supplier-bill-drafts'
import { supplierList } from '../suppliers'
import { documentReview, documentReviewScript, reviewCatalog } from './document-review'
import { backLink, card, field, fileField, form, h, hidden, select, table } from './html'
import { page } from './shell'

export async function supplierBillsPage(env: Bindings, actor: Actor, url: URL) {
  const revisionId = url.searchParams.get('revision') || ''
  const [drafts, suppliers, parts, revision] = await Promise.all([
    billDrafts(env), supplierList(env), partList(env, actor),
    revisionId ? one(env, `SELECT r.id,r.revision,r.snapshot,p.number,p.id AS order_id FROM gk_purchase_revisions r
      JOIN gk_purchase_orders p ON p.id=r.order_id WHERE r.id=?`, revisionId) : null,
  ])
  insist(!revisionId || revision, 'purchase_revision_not_found', 404)
  const active = suppliers.filter(supplier => supplier.active)
  const catalog = await reviewCatalog(env, active.map(supplier => supplier.id))
  const facts = revision ? JSON.parse(revision.snapshot) : null
  const row = h`<fieldset data-bill-line><legend>Bill line</legend>
    <label>Stock part <select name="part" required><option value="">Choose stock part</option>
      ${parts.map(part => h`<option value="${part.id}">${part.number} · ${part.name} (${part.unit})</option>`)}
    </select></label>
    <div class="gk-grid">
      <label>Vendor SKU <input name="vendorSku" maxlength="160"></label>
      <label>Quantity <input name="quantity" inputmode="decimal" required></label>
      <label>Unit <input name="unit" maxlength="20" required></label>
      <label>USD per unit <input name="unitPrice" inputmode="decimal" required></label>
    </div><button class="gk-secondary" type="button" data-remove-bill-line hidden>Remove bill line</button></fieldset>`
  const body = h`${backLink('/app/purchasing', 'Purchasing')}<h1>Supplier bills</h1>
    <p class="gk-lede">Keep reviewed supplier invoices as drafts for purchasing follow-up.</p>
    <div data-document-workspace>
    ${documentReview('invoice', { suppliers: active.map(({ id, name }) => ({ id, name })), parts: parts.map(({ id, number, name, unit }) => ({ id, number, name, unit })), catalog,
      targetSupplier: facts?.supplier.id, expectedTax: facts?.salesTaxCents, lines: facts?.lines })}
    ${card('Supplier bill draft', h`<div data-document-draft>${form('bill.draft', '/app/supplier-bills/{id}', h`
      ${revision ? h`${hidden('revisionId', revision.id)}<p>Linked to <a href="/app/purchase-orders/${revision.order_id}">PO-${revision.number}</a>, revision ${revision.revision}.</p>` : ''}
      ${select('Supplier', 'supplier', active.map(supplier => ({ value: supplier.id, label: supplier.name })), facts?.supplier.id, { blank: 'Choose an active supplier' })}
      ${field('Invoice reference', 'reference')}
      <div data-bill-lines>${row}</div><template data-bill-line-template>${row}</template>
      <p><button type="button" class="gk-secondary" data-add-bill-line hidden>Add bill line</button></p>
      <div class="gk-grid">${field('Freight (USD)', 'freight', { value: '0.00', attrs: 'inputmode="decimal"' })}
      ${field('Sales tax (USD)', 'salesTax', { value: '0.00', attrs: 'inputmode="decimal"' })}</div>
      ${fileField('Original invoice', 'invoiceSource', { accept: '.pdf,.png,.jpg,.jpeg', hint: 'Optional. Keep the source file with this draft (up to 1.5 MB).' })}
    `, 'Save bill draft', { multipart: true })}</div>`)}
    </div>
    ${card('Saved bill drafts', drafts.length ? table(['Invoice', 'Supplier', 'Saved by', 'Saved at'], drafts.map(draft => [
      h`<a href="/app/supplier-bills/${draft.id}">${draft.invoice_reference}</a>`, draft.supplier, draft.buyer, showInstant(draft.created_at, actor.zone),
    ]), 'Saved bill drafts', { wrap: [0, 1, 2] }) : h`<p>No supplier bill drafts yet.</p>`)}`
  return page(env, 'Supplier bills', actor, body, { url, script: documentReviewScript, documentReader: true })
}

export async function supplierBillPage(env: Bindings, actor: Actor, url: URL, id: string) {
  const draft = await billDraft(env, id)
  return page(env, draft.invoice_reference, actor, h`${backLink('/app/supplier-bills', 'Supplier bills')}<h1>Bill draft ${draft.invoice_reference}</h1>
    ${card('Reviewed invoice', h`<dl><dt>Supplier</dt><dd>${draft.supplier}</dd><dt>Saved by</dt><dd>${draft.buyer} · ${showInstant(draft.created_at, actor.zone)}</dd>
      <dt>Freight</dt><dd>${usd(draft.freightCents)}</dd><dt>Sales tax</dt><dd>${usd(draft.salesTaxCents)}</dd>
      ${draft.order_id ? h`<dt>Purchase order</dt><dd><a href="/app/purchase-orders/${draft.order_id}">PO-${draft.order_number}</a>, revision ${draft.revision}</dd>` : ''}</dl>
      ${table(['Stock part', 'Vendor SKU', 'Quantity', 'Unit', 'USD per unit'], draft.lines.map(line =>
        [line.partName, line.vendorSku, line.quantity, line.unit, usd(line.unitPriceCents)]), 'Reviewed bill lines', { wrap: [0, 1] })}
      ${draft.source_name ? h`<p><a href="/app/supplier-bill-sources/${id}">Download ${draft.source_name}</a><span class="gk-sub">SHA-256 ${draft.source_sha256}</span></p>` : ''}`)}
  `, { url })
}
