import type { Bindings } from '../../auth.server'
import { safeReturnTo } from '../../modules/operator-auth/index.mjs'
import { requireCapability, type Actor } from '../actor'
import { bulk } from '../control'
import { insist } from '../core'
import { showDate } from '../dates'
import { Input } from '../input'
import { assignable } from '../site'
import { backLink, card, describeError, field, h, hidden, select, table, woNumber } from './html'
import { page } from './shell'

const ACTIONS = [
  { value: 'assign', label: 'Assign' },
  { value: 'reschedule', label: 'Reschedule' },
  { value: 'cancel', label: 'Cancel work orders' },
]

export function workBulkControls(people: Awaited<ReturnType<typeof assignable>>, returnTo: string) {
  return h`<div class="gk-bulk-controls"><p>Select work orders on this page to edit together.</p>
    ${hidden('returnTo', returnTo)}<div class="gk-inline">
      ${select('Bulk action', 'action', ACTIONS, '', { blank: 'Choose an action' })}
      <div data-bulk-action="assign">${select('Assignee', 'assignee', people.map(person => ({ value: person.id, label: person.name })), '', { required: false, blank: 'Choose a person' })}</div>
      <div data-bulk-action="reschedule">${field('New due date', 'due', { type: 'date', required: false })}</div>
      <div data-bulk-action="cancel">${field('Cancellation reason', 'reason', { required: false, attrs: 'maxlength="500"' })}</div>
      <button type="submit" class="gk-secondary">Preview changes</button>
    </div></div>`
}

const OUTCOME: Record<string, string> = {
  would_change: 'Would change',
  changed: 'Changed',
  unchanged: 'Already assigned to this person',
  stale: 'Stale. This work order changed. Reload Work and preview again.',
  work_order_not_open: 'Work order is no longer open',
  work_order_not_found: 'Work order is no longer available',
  assignee_not_in_team: 'Assignee is outside this work order’s team',
  parts_still_issued: 'Return the issued parts first',
  downtime_open: 'End the open downtime first',
}

export async function workBulkPage(env: Bindings, actor: Actor, input: Input, url: URL, preview: boolean) {
  requireCapability(actor, 'work.assign')
  const original = new URL(safeReturnTo(input.text('returnTo', { optional: true, max: 300 }), '/app'), url.origin)
  const returnTo = original.pathname === '/app' ? original.pathname + original.search : '/app'
  const selected = input.list('selection').map(value => {
    const pair = /^([\w-]{1,100}):(\d{1,7})$/.exec(value)
    insist(pair, 'invalid_workOrder')
    return { id: pair[1], version: pair[2], value }
  })
  insist(selected.length, 'select_work_orders')
  const action = input.text('action', { max: 20 })
  const parameter = { assign: 'assignee', reschedule: 'due', cancel: 'reason' } as const
  insist(Object.hasOwn(parameter, action), 'invalid_action')
  const key = parameter[action as keyof typeof parameter]
  const value = input.text(key, { max: 500 })
  const assignee = key === 'assignee' ? (await assignable(env)).find(person => person.id === value)?.name : null
  const result = await bulk(env, actor, Input.of({
    workOrder: selected.map(row => row.id), version: selected.map(row => row.version), action, [key]: value, preview,
  }))
  const heading = preview ? 'Preview bulk changes' : 'Bulk changes results'
  const outcomes = table(['Work order', 'Outcome', 'Consequences'], result.rows.map(row => [
    row.number === null ? 'Unavailable work order' : h`<a href="/app/work/${row.id}">${woNumber(row.number)}</a>`,
    OUTCOME[row.outcome] ?? describeError(row.outcome),
    row.notes.length ? h`<ul>${row.notes.map(note => h`<li>${note}</li>`)}</ul>`
      : ['would_change', 'changed', 'unchanged'].includes(row.outcome) ? 'No schedule or open follow-up effects.' : '—',
  ]), heading, { wrap: [1, 2] })
  const count = result.rows.filter(row => row.outcome === (preview ? 'would_change' : 'changed')).length
  const summary = key === 'assignee' ? `Assign to ${assignee ?? 'the selected person'}`
    : key === 'due' ? `Reschedule to ${showDate(value)}` : `Cancel work orders · ${value}`
  const confirm = preview && count ? h`<form method="post" action="/app/work/bulk-apply" class="gk-form">
    ${hidden('returnTo', returnTo)}${hidden('action', action)}${hidden(key, value)}
    ${selected.filter((_, index) => result.rows[index].outcome === 'would_change').map(row => hidden('selection', row.value))}
    <div class="gk-actions"><button type="submit">Confirm changes</button></div></form>` : ''
  return page(env, heading, actor, h`${backLink(returnTo, 'Back to Work')}<h1>${heading}</h1><p class="gk-lede">${summary}</p>
    ${card('Work order outcomes', h`<p role="status">${count} of ${result.rows.length} work orders ${preview ? 'would change. No work orders have been changed.' : 'changed.'}</p>${outcomes}${confirm}`)}`, { url })
}
