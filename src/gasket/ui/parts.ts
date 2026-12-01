import { stockSources } from '../stock-sources'
import { insist } from '../core'
import { site } from '../site'
import { customCard, customInputs } from './custom-fields'
import { catalogImportCard, catalogCard, photosCard, mergeCard } from './part-catalog'
import { lookupPart } from '../catalogs'
// Parts: on-hand, receiving and physical counts, and each part's movements.
import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { newId } from '../core'
import { showInstant } from '../dates'
import { partDetail, partList } from '../parts'
import { kitList } from '../reservations'
import { showNumber } from '../quantity'
import { usd } from '../bad-actors'
import { STOREROOMS } from '../stock-transfers'
import { POLICY } from '../valuation'
import { countsCard } from './counts'
import { amount, backLink, band as headerBand, card, checkbox, field, form, h, hidden, select, table, tag, woNumber } from './html'
import { binDrawing } from './icons'
import { page } from './shell'

const KIND: Record<string, string> = { opening: 'Opening stock', receive: 'Received', issue: 'Issued', return: 'Returned', count: 'Physical count', quarantine: 'Damaged return quarantine', transfer_out: 'Transfer dispatched', transfer_in: 'Transfer received' }

export async function partsPage(env: Bindings, actor: Actor, url: URL) {
  if(url.searchParams.has('number')) { const part=await lookupPart(env,actor,url); return new Response(null,{status:303,headers:{location:`/app/parts/${part.id}`}}) }
  const namedSite = url.searchParams.get('site')
  if (namedSite) insist(namedSite === (await site(env))?.name, 'site_not_found', 404)
  const bin = url.searchParams.get('bin')
  const sources = bin === null ? [] : (await stockSources(env, actor)).filter(row => row.bin === bin)
  const binStock = bin === null ? '' : card(`Bin ${bin}`, sources.length ? table(['Part', 'Lot and serial', 'Source stock', 'Available', 'Expiry'], sources.map(row => [
    h`<a href="/app/parts/${row.part_id}#stock-sources">${row.number} ${row.name}</a>`, [row.lot, row.serial].filter(Boolean).join(' · ') || 'Not recorded',
    amount(row.onHand, row.unit), h`${amount(row.available, row.unit)}${row.reconciliationRequired ? h`<span class="gk-sub">${row.reconciliationRequired}</span>` : ''}`, row.expires_on || 'Not recorded',
  ]), 'Bin receipt sources', { wrap: [0, 1, 3, 4] }) : h`<p>No receipt stock source matches this bin.</p>`, { id: 'bin-stock' })
  const parts = await partList(env, actor)
  const manage = can(actor, 'register.manage')
  const list = parts.length ? table(['Part', 'On hand', 'Available for work', 'Minimum', 'Location', ''], parts.map(part => [
    h`<a href="/app/parts/${part.id}">${part.name}</a><span class="gk-sub">${part.number}${part.origin === 'import' ? ' · moved in' : ''}</span>`, amount(part.onHand, part.unit), h`${amount(part.available, part.unit)}${part.reserved !== '0' ? h`<span class="gk-sub">${amount(part.reserved, part.unit)} reserved</span>` : ''}`, amount(part.minimum, part.unit), part.location ?? '—', part.below ? tag('Below minimum') : '']), 'Parts', { wrap: [0, 4] })
    : h`<div class="gk-empty"><h2>No parts yet</h2><p>${manage ? 'Add the spares you keep below, or move in your MaintainX part export.' : 'A maintenance lead keeps the parts list.'}</p></div>`
  const create = manage ? card('Add a part', form('part.create', '/app/parts/{id}', h`<div class="gk-grid">${field('Part number', 'number')}${field('Name', 'name')}${field('Unit', 'unit', { value: 'each', hint: 'each, L, m, kg…' })}${field('Minimum on hand', 'minimum', { required: false, value: '0', attrs: 'inputmode="decimal"' })}${field('Location', 'location', { required: false })}${field('Category','category',{required:false})}</div>${await customInputs(env,'part')}`, 'Add part'), { id: 'add-part' }) : ''
  // PART-002: repair kits, reserved to work as a whole.
  const kits = await kitList(env)
  const kitCard = card('Repair kits', h`${kits.length ? h`<ul class="gk-plain-list">${kits.map(kit => h`<li><b>${kit.name}</b><span class="gk-sub">${kit.lines.map(line => `${line.quantity} ${line.unit} ${line.number} ${line.name}`).join(' · ')}</span></li>`)}</ul>` : h`<p class="gk-muted">No repair kits yet.</p>`}
    ${manage && parts.length ? form('kit.create', '/app/parts', h`${field('Kit name', 'name')}${[0, 1, 2, 3].map(() => h`<div class="gk-grid">${select('Part', 'part', parts.map(part => ({ value: part.id, label: `${part.number} ${part.name}` })), '', { required: false, blank: 'No part' })}${field('Quantity', 'quantity', { required: false, attrs: 'inputmode="decimal"' })}</div>`)}`, 'Make kit', { secondary: true }) : ''}`, { id: 'kits' })
  // PART-007: the stock's value and the period reconciliation download.
  const valuation = card('Stock value', h`<p><span class="gk-big">${usd(parts.reduce((sum, part) => sum + part.valueCents, 0))}</span></p><p class="gk-muted">${POLICY}</p>
    ${can(actor, 'history.export') ? h`<form method="get" action="/app/parts/valuation.csv" class="gk-form"><div class="gk-grid">${field('From', 'from', { type: 'date', value: `${actor.today.slice(0, 8)}01` })}${field('To', 'to', { type: 'date', value: actor.today })}</div><div class="gk-actions"><button type="submit" class="gk-secondary">Download reconciliation</button></div></form>` : ''}`, { id: 'valuation' })
  return page(env, 'Parts', actor, h`<div class="gk-columns"><div class="gk-col-main"><div class="gk-head"><div><h1>Parts</h1><p class="gk-lede">Spares on the shelf, what work used them, and physical counts.</p></div></div>${card('Find a part number',h`<form method="get" action="/app/parts" class="gk-form">${field('Scan or enter a part, manufacturer or vendor number','number')}<div class="gk-actions"><button type="submit" class="gk-secondary">Find part</button></div></form>`)}${card('Find a stock bin',h`<form method="get" action="/app/parts" class="gk-form">${field('Scan or enter a bin name','bin',{value:bin ?? ''})}<div class="gk-actions"><button type="submit" class="gk-secondary">Find bin</button></div></form>`)}${binStock}${can(actor,'history.export') ? h`<p><a href="/app/parts.csv">Download register CSV</a></p>` : ''}${list}</div><div class="gk-col-side">${create}${await catalogImportCard(env,actor)}${await countsCard(env, actor, parts)}${valuation}${kitCard}</div></div>`, { url })
}

export async function partPage(env: Bindings, actor: Actor, id: string, url: URL) {
  const part = await partDetail(env, actor, id)
  const back = `/app/parts/${part.id}`
  const manage = can(actor, 'register.manage')
  const band = headerBand({ id: 'part-name', eyebrow: part.number, title: part.name, facts: [part.location ?? 'No shelf location'], status: part.on_hand < part.minimum_milli ? tag('Below minimum') : '',
    meta: [{ label: 'On hand', value: h`<span class="gk-big">${amount(part.onHand, part.unit)}</span>` }, { label: 'Reserved', value: amount(part.reserved, part.unit) }, { label: 'Available', value: amount(part.available, part.unit) }, { label: 'Minimum', value: amount(part.minimum, part.unit) }, { label: 'Stock value', value: usd(part.valueCents) }, { label: 'Average cost', value: part.averageCents === null ? '—' : `${usd(part.averageCents)} per ${part.unit}` }, { label: 'Vendor price', value: part.price_cents === null ? 'Not set' : usd(part.price_cents) }], art: binDrawing })
  const STATE: Record<string, string> = { open: 'Reserved', issued: 'Issued', released: 'Released' }
  const held = card('Reservations', part.reservations.length ? table(['Work order', 'Quantity', 'Still needed', 'State'], part.reservations.map((row: any) => [h`<a href="/app/work/${row.workOrder.id}">${woNumber(row.workOrder.number)}</a> ${row.workOrder.title}${row.insteadOf ? h`<span class="gk-sub">Instead of ${row.insteadOf.number}</span>` : ''}`,
    amount(row.quantity, part.unit), amount(row.stillNeeded, part.unit), h`${tag(STATE[row.state])}${row.releaseReason ? h`<span class="gk-sub">${row.releaseReason}</span>` : ''}`]), 'Reservations', { wrap: [0, 3] }) : h`<p class="gk-muted">Nothing reserved.</p>`, { id: 'reservations' })
  const others = (await partList(env, actor)).filter(row => row.id !== part.id)
  const subs = card('Approved substitutes', h`${part.substitutes.length ? h`<ul class="gk-plain-list">${part.substitutes.map((row: any) => h`<li>${row.substitute_number} ${row.substitute_name} may fill ${row.part_number} ${row.part_name}<span class="gk-sub">${row.approved_by ?? '—'}${row.reason ? ` · ${row.reason}` : ''}</span></li>`)}</ul>` : h`<p class="gk-muted">No approved substitutes.</p>`}
    ${manage && others.length ? form('part.substitute', back, h`${hidden('part', part.id)}${select('Substitute part', 'substitute', others.map(row => ({ value: row.id, label: `${row.number} ${row.name}` })), '', { blank: 'Choose a part' })}${field('Reason', 'reason', { required: false })}${checkbox('Withdraw this approval', 'withdraw')}`, 'Save approval', { secondary: true }) : ''}`, { id: 'substitutes' })
  const moves = card('Movements', part.moves.length ? table(['When', 'Movement', 'Quantity', 'Value', 'Work order', 'By', 'Note'], part.moves.map((move: any) => [showInstant(move.at, actor.zone), h`${KIND[move.kind]}${move.kind.startsWith('transfer_') ? h`<span class="gk-sub">${STOREROOMS[move.storeroom as keyof typeof STOREROOMS]}</span>` : ''}`,
    move.kind === 'count' ? h`Counted ${amount(move.counted, part.unit)}<span class="gk-sub">variance ${move.quantity_milli > 0 ? '+' : ''}${showNumber(move.quantity)}${move.reason ? ` · ${move.reason}` : ''}</span>` : `${move.quantity_milli > 0 ? '+' : ''}${amount(move.quantity, part.unit)}`,
    move.value_cents === null ? 'Unpriced' : h`${usd(move.value_cents)}${move.kind === 'receive' ? h`<span class="gk-sub">${move.unit_price_cents === null ? 'no unit price' : `${usd(move.unit_price_cents)} each`}${move.freight_cents ? ` · freight ${usd(move.freight_cents)}` : ''}${move.tax_cents ? ` · tax ${usd(move.tax_cents)}` : ''}</span>` : ''}`,
    move.work_order_id ? h`<a href="/app/work/${move.work_order_id}">${woNumber(move.work_order_number)}</a>` : '—', move.actor ?? (move.kind === 'opening' ? 'Move-in' : '—'), move.note ?? '']), 'Movements', { wrap: [6] }) : h`<p class="gk-muted">No movements yet.</p>`, { id: 'moves' })
  const quarantine = part.quarantines.length ? card('Damaged work returns', h`<p>${amount(part.quarantinedQuantity, part.unit)} held apart from usable stock, at original issue value ${usd(part.quarantinedValueCents)}. Held items cannot be issued. The owner records inspection before releasing usable goods or writing off damaged goods.</p>${table(['Work order', 'Returned', 'Still held', 'Held value', 'Reason', 'By', 'When'], part.quarantines.map((row: any) => [h`<a href="/app/work/${row.work_order_id}">${woNumber(row.work_order_number)}</a>`, amount(row.quantity, part.unit), amount(row.remaining, part.unit), usd(row.remaining_value_cents), row.reason, row.actor, showInstant(row.at, actor.zone)]), 'Damaged returns', { wrap: [4,5,6] })}
    ${part.quarantines.map((row: any) => h`${row.dispositions.length ? h`<h3>Disposition of ${woNumber(row.work_order_number)} return</h3>${table(['Outcome', 'Quantity', 'Value', 'Reason', 'By', 'When'], row.dispositions.map((event: any) => [event.kind === 'release' ? 'Released after inspection' : 'Written off', amount(event.quantity, part.unit), usd(event.value_cents), event.reason, event.actor_name, showInstant(event.at, actor.zone)]), 'Disposition history', { wrap: [0,3,4,5] })}` : ''}
    ${can(actor, 'site.manage') && row.remaining_milli > 0 ? form('part.quarantine.dispose', back, h`${hidden('returnId', row.id)}${hidden('identity', newId())}<p>Return from ${woNumber(row.work_order_number)}: ${amount(row.remaining, part.unit)} still held.</p>${select('Disposition', 'kind', [{ value: 'release', label: 'Release after inspection' }, { value: 'write_off', label: 'Write off damaged goods' }], '', { blank: 'Choose a disposition' })}${field('Quantity', 'quantity', { attrs: 'inputmode="decimal"' })}${field('Inspection reason', 'reason')}${checkbox('I inspected these goods and confirm this disposition', 'confirmed')}`, 'Record disposition', { secondary: true }) : ''}`)}`, { id: 'damaged-returns' }) : ''

  const side = manage ? h`${card('Receive stock', form('part.receive', back, h`${hidden('part', part.id)}${field(`Quantity (${part.unit})`, 'quantity', { attrs: 'inputmode="decimal"' })}<div class="gk-grid">${field(`Unit price (USD per ${part.unit})`, 'unitPrice', { required: false, attrs: 'inputmode="decimal"', hint: part.price_cents === null ? 'Leave blank if unknown.' : `Blank uses the vendor price, ${usd(part.price_cents)}.` })}${field('Freight (USD)', 'freight', { required: false, attrs: 'inputmode="decimal"' })}${field('Sales tax (USD)', 'tax', { required: false, attrs: 'inputmode="decimal"' })}</div>${field('Note', 'note', { required: false, hint: 'Supplier, docket or reason.' })}`, 'Receive', { secondary: true }), { id: 'receive' })}
    ${card('Vendor price', form('part.price', back, h`${hidden('part', part.id)}${field('Price per unit (USD)', 'price', { required: false, value: part.price_cents === null ? '' : (part.price_cents / 100).toFixed(2), attrs: 'inputmode="decimal"', hint: 'Changing it never revalues stock or work already done.' })}`, 'Save price', { secondary: true }), { id: 'price' })}
    ${card('Record a physical count', form('part.count', back, h`${hidden('part', part.id)}${hidden('storeroom', 'main')}${hidden('seen', part.seen)}${hidden('revision',part.revision)}${field(`Counted in Main storeroom (${part.unit})`, 'counted', { attrs: 'inputmode="decimal"', hint: 'Count usable stock on the Main storeroom shelf.' })}${field('Note', 'note', { required: false })}`, 'Record count', { secondary: true }), { id: 'count', extra: h`<span class="gk-count">Records the difference from ${amount(part.mainOnHand, part.unit)}</span>` })}` : ''
  const sources: Awaited<ReturnType<typeof stockSources>> = part.stockSources
  const receiptStock = card('Receipt stock sources', sources.length ? table(['Bin', 'Lot and serial', 'Expiry', 'Source stock', 'Available'], sources.map(row => [
    row.bin || 'Unspecified', [row.lot, row.serial].filter(Boolean).join(' · ') || 'Not recorded', row.expires_on || 'Not recorded',
    amount(row.onHand, row.unit), h`${amount(row.available, row.unit)}${row.reconciliationRequired ? h`<span class="gk-sub">${row.reconciliationRequired}</span>` : ''}`,
  ]), 'Receipt stock sources', { wrap: [0, 1, 2, 4] }) : h`<p>No receipt sources recorded.</p>`, { id: 'stock-sources' })
  return page(env, part.name, actor, h`${backLink('/app/parts', 'Parts')}${band}<div class="gk-columns"><div class="gk-col-main">${await customCard(env, actor, 'part', part.id, part.category, back)}${catalogCard(part,actor)}${held}${receiptStock}${quarantine}${moves}${mergeCard(part,others,actor)}</div><div class="gk-col-side">${photosCard(part,actor)}${side}${subs}</div></div>`, { url })
}
