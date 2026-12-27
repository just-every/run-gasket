// Escaped markup and the small form, table and card helpers every screen uses.
// Every value is escaped; pages need no script. The page shell is shell.ts.
import { showNumber, woDigits } from '../quantity'
import { ICON, machine } from './icons'

export const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!))

export type Html = { html: string }
export const raw = (html: string): Html => ({ html })
export function h(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0]
  values.forEach((value, index) => { out += render(value) + strings[index + 1] })
  return { html: out }
}
function render(value: unknown): string {
  if (value === null || value === undefined || value === false) return ''
  if (Array.isArray(value)) return value.map(render).join('')
  if (typeof value === 'object' && 'html' in (value as Html)) return (value as Html).html
  return esc(value)
}

export const initials = (name: string) => name.split(/\s+/).filter(Boolean).map(part => part[0]).slice(0, 2).join('').toUpperCase()

const ERRORS: Record<string, string> = {
  use_change_role: 'use the existing role to re-invite this person. To change it, use Change role.',
  invalid_quiet_hours: 'enter two different quiet-hour times or leave both blank.',
  stale: 'someone changed this record first. Reload and try again.',
  occurrence_moved: 'this visit is no longer due. Check Schedules for the current date and work order.',
  occurrence_settled: 'the visit on that date was already closed or skipped. Ask to defer to a different date.',
  contractor_qualification_expired: 'the qualification must cover the full asset access window.',
  contractor_insurance_expired: 'the insurance must cover the full asset access window.',
  contractor_recipient_is_member: 'use an external supplier email address.',
  contractor_evidence_incomplete: 'the contractor needs to submit evidence, time, materials and invoice details. Return the submission for correction.',
  contractor_invoice_mismatch: 'the invoice total must match the approved quote. Return the submission for correction.',
  contractor_access_denied: 'this repair link or session is unavailable. Ask the maintenance lead for current access.',
  external_repair_requires_acceptance: 'the supervisor must accept the contractor submission before the invoice can post.',
  invalid_grant_expiry: 'choose a future expiry within the approved asset access window.',
  insufficient_stock: 'there is not that much of this part on hand.',
  source_reconciliation_required: 'this part has an unattributed stock change. Bin reconciliation is required before further issues.',
  stock_source_required: 'choose the receipt source for this controlled stock.',
  source_stock_unavailable: 'that receipt source does not have enough available stock. Reload before choosing another source.',
  stock_expired: 'this receipt source has expired and cannot be issued.',
  issue_replayed: 'this issue identity has already been used. No stock moved.',
  transfer_stock_unavailable: 'the sending storeroom has insufficient stock.',
  transfer_stock_reserved: 'the sending storeroom needs this stock for existing work reservations.',
  transfer_stock_source_required: 'this transfer needs stock that has no controlled receipt source.',
  transfer_stock_value_unreconciled: 'the sending storeroom has a negative value that needs reconciliation.',
  transfer_independent_actor_required: 'the sender and the person approving, receiving or writing off the transfer must be different people.',
  transfer_quantity_unavailable: 'the quantity exceeds the balance in transit.',
  transfer_identity_conflict: 'this confirmation was already used for a different quantity or action.',
  transfer_loss_confirmation_required: 'confirm that you approve the loss and its value.',
  invalid_transfer_storerooms: 'choose two different storerooms.',
  count_storeroom_required: 'choose the Main storeroom explicitly when this part has stock in Secondary.',
  invalid_count_storeroom: 'physical counts are recorded for the Main storeroom.',
  source_issue_required: 'choose the original controlled issue for this return.',
  source_issue_not_found: 'the selected issue does not belong to this part and work order.',
  serial_requires_one_unit: 'a serial identifies one whole unit; it cannot be split.',
  supplier_bill_identity_conflict: 'this delivery or supplier invoice number already has a recorded bill.',
  bill_already_approved: 'a reviewer already approved this discrepancy.',
  inspection_identity_conflict: 'this inspection was already saved with different details.',
  return_exceeds_issue: 'you can only return what this work order still holds.',
  not_your_work: 'this work order is assigned to someone else.',
  own_work: 'you cannot review work you did yourself.',
  own_proposal: 'someone other than the person who prepared it must decide.',
  not_ready_for_review: 'the work order is not complete yet.',
  meter_went_backwards: 'a counter reading cannot be lower than an earlier one. Record the reset, replacement or rollover first.',
  readings_after_change: 'readings are already kept at or after that time. A counter change only follows the latest reading.',
  unit_mismatch: 'the reading is in a different unit from the meter.',
  opcua_mapping_exists: 'this gauge already has an OPC UA mapping.',
  opcua_requires_live_gauge: 'choose a gauge meter on an active asset.',
  opcua_token_in_use: 'generate a separate gateway token for this mapping.',
  state_in_future: 'a state change cannot take effect in the future.',
  downtime_already_open: 'this asset already has open downtime.',
  downtime_overlaps: 'the asset was already down then. Start the downtime after the earlier one ended.',
  open_work_exists: 'this asset still has open work orders.',
  asset_tag_taken: 'another asset already uses that tag.',
  part_number_taken: 'another part already uses that number.',
  proposal_stale: 'the records changed after this proposal was prepared. Ask for a new one.',
  repair_bom_required: 'publish a bill of materials with parts that fit the asset.',
  repair_tools_required: 'name the required tools on the work order or the asset’s bill of materials.',
  repair_slot_unavailable: 'no qualified technician and calibrated tools are free together for that duration. Check resource settings or change the window.',
  purchase_draft_submitted: 'this repair draft already has a requisition.',
  reviewed_fingerprint_changed: 'the files changed since the dry run. Run the dry run again.',
  fiix_destination_changed: 'the asset register changed before this batch could finish. Check the Fiix journal for progress before continuing or cancelling.',
  fiix_review_required: 'preview the same Fiix CSV and apply the reviewed rows to continue.',
  undo_blocked: 'later Gasket records depend on this move-in. Reverse them first.',
  native_edit_conflict: 'an imported record was edited or has later dependencies. Inspect its reconciliation before retrying.',
  record_is_immutable: 'this record is kept as history and cannot be changed.',
  forbidden: 'your role does not allow this.',
  request_reply_required: 'write a message or attach a photo.',
  request_not_open: 'this request is closed to new replies.',
  too_many_photos: 'this request already has the maximum of five photos.',
  access_ended: 'this person no longer has access.',
  precondition_failed: 'something changed first. Reload and try again.',
  parts_still_issued: 'return the issued parts first.',
  insufficient_available: 'there is not enough available stock for this reservation. Check the receipt sources and existing reservations.',
  substitute_not_approved: 'that part is not an approved substitute. A lead approves substitutes on the part.',
  substitute_not_compatible: 'that alternate does not fit this asset\'s serial number or model.',
  part_not_compatible: 'that part does not fit this asset\'s serial number or model.',
  already_reserved: 'this work order already holds a reservation of that part. Release it first.',
  downtime_open: 'end the open downtime first.',
  not_overdue: 'this work order is no longer overdue.',
  not_assigned: 'nobody holds this work order, so there is no one to keep it with.',
  plan_to_self: 'choose someone other than yourself; the work order page assigns anyone.',
  cycle: 'an asset cannot sit under itself or anything below it.',
  parent_level: 'that parent cannot hold this level: buildings hold lines, lines hold machines, machines hold components.',
  active_children: 'move or retire the assets under this one first.',
  parent_retired: 'the parent is retired.',
  checklist_manual_unavailable: 'choose a current, unexpired text manual for this asset.',
  checklist_manual_unreadable: 'this manual has no readable UTF-8 text. Upload a text revision and try again.',
  checklist_repair_unavailable: 'choose a closed corrective work order for this asset.',
  checklist_sources_changed: 'the asset or its sources changed. Draft again and review the current sources.',
  checklist_draft_published: 'this draft has already been published.',
  checklist_review_required: 'confirm that you reviewed the cited sources and final steps.',
  checklist_conflict_resolution_required: 'record how you resolved the flagged differences.',
}
export const describeError = (code: string) => Object.hasOwn(ERRORS, code) ? ERRORS[code] : code.replace(/_/g, ' ') + '.'

export const hidden = (name: string, value: unknown) => h`<input type="hidden" name="${name}" value="${value}">`

/** A POST form to the shared action door; returnTo may contain {id} for the created record. */
export function form(action: string, returnTo: string, fields: unknown, submit: string, { multipart = false, secondary = false, layout = '' } = {}) {
  return h`<form method="post" action="/app/do/${action}" class="gk-form${layout ? ` ${layout}` : ''}"${multipart ? raw(' enctype="multipart/form-data"') : ''}>${hidden('returnTo', returnTo)}${fields}<div class="gk-actions"><button type="submit"${secondary ? raw(' class="gk-secondary"') : ''}>${submit}</button></div></form>`
}

let sequence = 0
const uid = (name: string) => `f-${name.replace(/[^\w-]/g, '')}-${(sequence = (sequence + 1) % 1_000_000)}`

export function field(label: string, name: string, { type = 'text', value = '', required = true, hint = '', attrs = '' }: { type?: string; value?: unknown; required?: boolean; hint?: string; attrs?: string } = {}) {
  const id = uid(name)
  return h`<div class="gk-field"><label for="${id}">${label}</label>${hint ? h`<p class="gk-hint" id="${id}-hint">${hint}</p>` : ''}<input id="${id}" type="${type}" name="${name}" value="${value}"${required ? raw(' required') : ''}${hint ? raw(` aria-describedby="${esc(id)}-hint"`) : ''}${attrs ? raw(` ${attrs}`) : ''}></div>`
}

export function area(label: string, name: string, { value = '', required = true, hint = '' }: { value?: unknown; required?: boolean; hint?: string } = {}) {
  const id = uid(name)
  return h`<div class="gk-field"><label for="${id}">${label}</label>${hint ? h`<p class="gk-hint" id="${id}-hint">${hint}</p>` : ''}<textarea id="${id}" name="${name}"${required ? raw(' required') : ''}${hint ? raw(` aria-describedby="${esc(id)}-hint"`) : ''}>${value}</textarea></div>`
}

export function select(label: string, name: string, options: { value: string; label: string }[], selected = '', { required = true, blank = '' } = {}) {
  const id = uid(name)
  return h`<div class="gk-field"><label for="${id}">${label}</label><select id="${id}" name="${name}"${required ? raw(' required') : ''}>${blank ? h`<option value="">${blank}</option>` : ''}${options.map(option => h`<option value="${option.value}"${option.value === selected ? raw(' selected') : ''}>${option.label}</option>`)}</select></div>`
}

export function fileField(label: string, name: string, { required = false, accept = '', hint = '', multiple = false } = {}) {
  const id = uid(name)
  return h`<div class="gk-field"><label for="${id}">${label}</label>${hint ? h`<p class="gk-hint" id="${id}-hint">${hint}</p>` : ''}<input id="${id}" type="file" name="${name}"${accept ? h` accept="${accept}"` : ''}${multiple ? raw(' multiple') : ''}${required ? raw(' required') : ''}${hint ? raw(` aria-describedby="${esc(id)}-hint"`) : ''}></div>`
}

export const checkbox = (label: string, name: string, checked = false) => h`<label class="gk-check"><input type="checkbox" name="${name}" value="yes"${checked ? raw(' checked') : ''}> ${label}</label>`

/** A table that stacks as label/value pairs on a phone; data-label carries the heading. Each cell's content is one
 *  element, so a phone row keeps a cell's sub-lines and tags together beside its label. On wider screens cells keep
 *  short values on one line; the `wrap` columns (free text) wrap. */
export const table = (headings: string[], rows: unknown[][], caption = '', { wrap = [] as number[] } = {}) => h`<div class="gk-table-wrap"><table>${caption ? h`<caption class="gk-visually-hidden">${caption}</caption>` : ''}<thead><tr>${headings.map(heading => h`<th scope="col">${heading}</th>`)}</tr></thead><tbody>${rows.map(row => h`<tr>${row.map((cell, index) => h`<td${wrap.includes(index) ? raw(' class="gk-wrap"') : ''}${headings[index] ? h` data-label="${headings[index]}"` : ''}><div class="gk-cell">${cell}</div></td>`)}</tr>`)}</tbody></table></div>`

/** A value with its unit, kept on one line: "12,408 h". */
export const amount = (value: unknown, unit: string) => `${showNumber(value)}\u00a0${unit}`

const TONES: Record<string, 'ok' | 'warn' | 'bad' | 'info'> = {
  pass: 'ok', 'in service': 'ok', closed: 'ok', approved: 'ok', found: 'ok', completed: 'ok', 'reviewed and closed': 'ok', active: 'ok',
  'in progress': 'info', submitted: 'info', 'waiting for review': 'info', medium: 'info', current: 'info',
  open: 'warn', pending: 'warn', 'due today': 'warn', 'needs attention': 'warn', returned: 'warn', 'found elsewhere': 'warn', 'below minimum': 'warn', due: 'warn', suspect: 'warn', 'stale (late)': 'warn', degraded: 'warn', 'evidence disagrees': 'warn',
  fail: 'bad', down: 'bad', overdue: 'bad', missing: 'bad', high: 'bad', cancelled: 'bad', rejected: 'bad', retired: 'bad', ended: 'bad', 'out of service': 'bad',
}
export const tag = (text: unknown) => { const key = String(text ?? '').toLowerCase(), tone = Object.hasOwn(TONES, key) ? TONES[key] : undefined; return h`<span class="gk-tag${tone ? ` gk-tone-${tone}` : ''}">${text}</span>` }

export function card(heading: string, body: unknown, { id = '', extra = '' as unknown } = {}) {
  const key = id || uid('card')
  return h`<section class="gk-card" id="${key}" aria-labelledby="${key}-h"><div class="gk-card-head"><h2 id="${key}-h">${heading}</h2>${extra}</div>${body}</section>`
}

/** Exact machine facts kept out of the work view, in a keyboard-operable disclosure. */
export const details = (facts: [string, unknown][]) => h`<details class="gk-details"><summary>Details</summary><dl>${facts.map(([key, value]) => h`<dt>${key}</dt><dd>${value}</dd>`)}</dl></details>`

export const STATUS: Record<string, string> = { open: 'Open', in_progress: 'In progress', submitted: 'Waiting for review', returned: 'Returned', closed: 'Reviewed and closed', cancelled: 'Cancelled', in_service: 'In service', degraded: 'Degraded', down: 'Down', out_of_service: 'Out of service', retired: 'Retired' }
export const OUTCOME: Record<string, string> = { pass: 'Pass', fail: 'Fail', attention: 'Needs attention' }
/** The asset beside its name in a list: its copper line drawing (decorative; the name is the label). */
export const assetMark = (asset: { name: string; category?: string | null }) => machine(asset)

/** A "← Back" link above a band. */
export const backLink = (href: string, label: string) => h`<p class="gk-back"><a href="${href}">${ICON.back}${label}</a></p>`

/** The record's header: its copper drawing, eyebrow, title and facts, then the status tag and meta pairs. */
export function band({ id, eyebrow, title, facts, status, meta, art }: { id: string; eyebrow: unknown; title: unknown; facts: unknown[]; status: unknown; meta: { label: string; value: unknown; icon?: Html }[]; art?: Html | null }) {
  return h`<section class="gk-band" aria-labelledby="${id}">${art ? h`<div class="gk-band-art">${art}</div>` : ''}<div class="gk-band-text"><p class="gk-eyebrow">${eyebrow}</p><h1 id="${id}">${title}</h1><p class="gk-facts">${facts.map(fact => h`<span>${fact}</span>`)}</p></div>
    <div class="gk-band-meta">${status}<dl>${meta.map(item => h`<div><dt>${item.label}</dt><dd>${item.icon ?? ''}${item.value}</dd></div>`)}</dl></div></section>`
}
export const woNumber = (number: number) => `WO-${woDigits(number)}`
