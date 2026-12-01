import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { usd } from '../bad-actors'
import { showInstant } from '../dates'
import { fromMilli } from '../quantity'
import type { purchaseReceiving } from '../receiving'
import { canReadBills, purchaseBills } from '../supplier-bills'
import { area, card, field, form, h, hidden, table, tag } from './html'

type Receiving = Awaited<ReturnType<typeof purchaseReceiving>>
type Bill = Awaited<ReturnType<typeof purchaseBills>>[number]
const decimal = { attrs: 'inputmode="decimal"' }
const receiptLink = (id: string, reference: string) => h`<a href="#receipt-${id}">Receipt ${reference}</a>`
const money = (amount: number | undefined) => amount === undefined ? '—' : usd(amount)

function invoiceForm(receipt: Receiving['receipts'][number], destination: string) {
  return h`<details class="gk-details"><summary>Record bill for receipt ${receipt.external_id} · revision ${receipt.revision}</summary>
    ${form('purchase.bill.record', destination, h`${hidden('receipt', receipt.id)}
      <div class="gk-grid">${field('Supplier invoice number', 'invoiceNumber')}${field('Invoice date', 'invoiceDate', { type: 'date' })}</div>
      <p>Enter the quantities, unit prices and sales tax shown on the supplier invoice. Leave all three fields blank for lines absent from the invoice.</p>
      ${receipt.snapshot.lines.map((line: { description: string; unit: string; unitPriceCents: number }, index: number) => {
        const received = receipt.lines.filter((row: { line_index: number }) => row.line_index === index)
        const quantity = received.reduce((sum: number, row: { quantity_milli: number }) => sum + row.quantity_milli, 0)
        const tax = received.reduce((sum: number, row: { tax_cents: number }) => sum + row.tax_cents, 0)
        return h`<fieldset><legend>Line ${index + 1} · ${line.description}</legend>${hidden('line', index)}
          <p>Delivered ${fromMilli(quantity)} ${line.unit} · approved price ${usd(line.unitPriceCents)} · receipt tax ${usd(tax)}</p>
          <div class="gk-grid">${field('Billed quantity', 'quantity', { ...decimal, required: false })}
          ${field('Billed unit price (USD)', 'unitPrice', { ...decimal, required: false })}
          ${field('Billed sales tax (USD)', 'salesTax', { ...decimal, required: false })}</div></fieldset>`
      })}
      ${field('Billed freight (USD)', 'freight', { ...decimal, value: '0.00' })}`, 'Record supplier bill')}
  </details>`
}

function billView(bill: Bill, actor: Actor, destination: string) {
  const match = bill.match
  return h`<details class="gk-details" open><summary>Invoice ${bill.invoice_number} · ${usd(match.total)} · ${bill.approved ? 'Approved for download' : 'Waiting for review'}</summary>
    <p>${receiptLink(bill.receipt_id, bill.external_id)} · PO revision ${bill.revision} · Invoice dated ${bill.invoice_date} · Recorded by ${bill.recorder}</p>
    ${table(['PO line', 'Ordered / delivered / billed', 'Unit price (PO / receipt / bill)', 'Sales tax (PO share / receipt / bill)', 'Discrepancy'],
      match.lines.map(line => [`${line.line + 1} · ${line.description}`,
        `${fromMilli(line.ordered)} / ${fromMilli(line.received)} / ${line.invoice ? fromMilli(line.invoice.quantity) : '—'} ${line.unit}`,
        `${usd(line.approvedPrice)} / ${money(line.receiptPrice ?? undefined)} / ${money(line.invoice?.unitPrice)}`,
        `${usd(line.approvedTax)} / ${usd(line.receiptTax)} / ${money(line.invoice?.tax)}`,
        line.differences.length ? line.differences.join(', ') : 'Matched']), 'Supplier bill comparison', { wrap: [0, 1, 2, 3, 4] })}
    <p>Freight · PO share ${usd(match.approvedFreight)} · Receipt ${usd(match.receiptFreight)} · Bill ${usd(match.freight)} ${match.freightMismatch ? tag('Freight discrepancy') : ''}</p>
    ${bill.approved_at !== null ? h`<p>Discrepancy approved by ${bill.approver} on ${showInstant(bill.approved_at, actor.zone)}. ${bill.approval_reason}</p>`
      : bill.approved ? h`<p>Automatic approval · all values match.</p>` : h`<p>Accounting download is held until a reviewer other than the bill recorder approves the discrepancy.</p>`}
    ${!bill.approved && can(actor, 'work.review') && bill.created_by !== actor.id ? form('purchase.bill.approve', destination,
      h`${hidden('bill', bill.id)}${area('Reason for approving the discrepancy', 'reason')}`, 'Approve discrepancy', { secondary: true }) : ''}
    ${bill.credits.length ? table(['Return date', 'PO line', 'Credited quantity', 'Credit (USD)', 'Reason'],
      bill.credits.map(credit => [showInstant(credit.at, actor.zone), credit.line + 1, fromMilli(credit.quantity),
        usd(credit.amount + credit.tax + credit.freight), credit.reason]), 'Linked supplier return credits', { wrap: [0, 4] }) : ''}
    ${bill.approved ? h`<p><a href="/app/purchase-bills/${bill.id}.csv">${bill.credits.length ? 'Download approved bill and linked credits (CSV)' : 'Download approved bill (CSV)'}</a></p>` : ''}
  </details>`
}

export async function supplierBillsPanel(env: Bindings, actor: Actor, receiving: Receiving) {
  if (!canReadBills(actor)) return ''
  const bills = await purchaseBills(env, actor, receiving.orderId)
  const billedReceipts = new Set(bills.map(bill => bill.receipt_id))
  const destination = `/app/purchase-orders/${receiving.orderId}#supplier-bills`
  return card('Supplier bills', h`<p>Match each bill to a delivery and its approved PO revision. Supplier returns credit the billed quantity at invoice prices, with prorated invoice tax and freight.</p>
    ${bills.map(bill => billView(bill, actor, destination))}
    ${receiving.receipts.length === 0 ? h`<p>Record a delivery to add its bill.</p>` : ''}
    ${can(actor, 'register.manage') ? receiving.receipts.filter(receipt => !billedReceipts.has(receipt.id)).map(receipt => invoiceForm(receipt, destination)) : ''}
    ${bills.length === 0 && receiving.receipts.length > 0 && !can(actor, 'register.manage') ? h`<p>No supplier bills recorded.</p>` : ''}`, { id: 'supplier-bills' })
}
