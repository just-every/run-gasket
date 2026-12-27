// PM-003 on the Schedules page: each calendar schedule's policy, the site's
// closures, and skip and deferral requests with their independent decisions.
import type { Actor } from '../actor'
import { can } from '../actor'
import type { SiteClosure } from '../calendar'
import { now, type Row } from '../core'
import { showClock, showDate, showInstant } from '../dates'
import { SCHEDULER } from '../scheduler'
import { card, field, form, h, hidden, raw, select, table, tag } from './html'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const chosen = (text: string | null) => text ? text.split(',').map(Number) : []

/** "fixed, Apr–Sep months, Mon/Wed, avoids closures" for one schedule. */
export function policyText(row: any) {
  if (!row.every_days && !row.every_months) return ''
  const months = chosen(row.months), days = chosen(row.weekdays)
  return [row.cadence === 'completion' ? 'from completion' : 'fixed dates', months.length ? `in ${months.map(month => MONTHS[month - 1]).join(', ')}` : '', days.length ? `on ${days.map(day => DAYS[day - 1]).join(', ')}` : '',
    row.observe_closures ? 'moves off closures' : 'runs through closures', `deferral up to ${row.max_defer_days} days`].filter(Boolean).join(' · ')
}

const boxes = (legend: string, name: string, labels: string[], picked: number[]) => h`<fieldset><legend>${legend}</legend>${labels.map((label, index) => h`<label class="gk-check"><input type="checkbox" name="${name}" value="${index + 1}"${picked.includes(index + 1) ? raw(' checked') : ''}> ${label}</label>`)}</fieldset>`

/** The calendar fields shared by creating and changing a schedule. */
export const policyFields = (row: any = {}) => h`${select('Cadence', 'cadence', [{ value: 'fixed', label: 'Fixed dates (from the planned date)' }, { value: 'completion', label: 'From completion (the day the work is approved)' }], row.cadence ?? 'fixed')}
  ${select('Holidays and shutdowns', 'observeClosures', [{ value: 'yes', label: 'Move off closed days' }, { value: 'no', label: 'Runs through closures' }], row.observe_closures === 0 ? 'no' : 'yes')}
  ${field('Deferral allowed up to (days)', 'maxDeferDays', { type: 'number', value: String(row.max_defer_days ?? 14), attrs: 'min="0" max="365"' })}
  ${boxes('Only in these months (none ticked: every month)', 'months', MONTHS, chosen(row.months ?? null))}${boxes('Only on these weekdays (none ticked: every day)', 'weekdays', DAYS, chosen(row.weekdays ?? null))}`

/** A pending skip or deferral on a schedule row, with the decision for an independent reviewer. */
export function pending(row: any, actor: Actor) {
  const ask = row.exceptions.find((item: any) => !item.decision)
  if (!ask) return ''
  const what = ask.kind === 'skip' ? `Skip of ${showDate(ask.occurrence)}` : `Deferral of ${showDate(ask.occurrence)} to ${showDate(ask.until)}`
  const own = ask.requested_by === actor.id
  // The lone owner of a site with no supervisor approves their own request with a second confirmation (single-approver).
  const decide = can(actor, 'work.review') && (!own || actor.role === 'owner') ? h`${form('schedule.exception', '/app/schedules', h`${hidden('exception', ask.id)}${hidden('decision', 'approve')}${own ? h`<label class="gk-check"><input type="checkbox" name="singleApprover" value="yes" required> I am the only approver on this site and approve my own request (single-approver)</label>` : ''}`, 'Approve', { secondary: true, layout: 'gk-inline' })}${form('schedule.exception', '/app/schedules', h`${hidden('exception', ask.id)}${hidden('decision', 'reject')}`, 'Reject', { secondary: true, layout: 'gk-inline' })}` : ''
  return h`<span class="gk-sub">${tag('Waiting for approval')} ${what}: ${ask.reason} (${ask.requested_by_name ?? '—'})</span>${decide}`
}

/** PM-001: when the scheduler last ran, when it did not, and what it issued late. */
export function schedulerCard(health: any, actor: Actor) {
  const elapsed = health.lastRun ? Math.floor((now() - health.lastRun) / 60_000) : 0
  const gaps = health.gaps.slice(0, 5).map((row: any) => h`<li>${tag('Missed runs')} Not running for ${row.minutes} minutes before ${showInstant(row.until, actor.zone)}</li>`)
  const late = health.late.slice(0, 10).map((row: any) => h`<li>${tag('Issued late')} <a href="/app/work/${row.id}">${row.title}</a>, due ${showDate(row.due_date)}, issued ${showDate(row.issued_on)}</li>`)
  return card('Automatic scheduling', h`<p>${health.lastRun
    ? h`Last automatic run ${showInstant(health.lastRun, actor.zone)} (${health.runs[0].state}).`
    : 'No automatic run recorded yet.'}</p>
    ${elapsed > SCHEDULER.missedAfterMinutes ? h`<p>${tag('Missed runs')} No automatic run in the last ${elapsed} minutes.</p>` : ''}
    ${gaps.length || late.length ? h`<ul class="gk-plain-list">${gaps}${late}</ul>` : ''}
    <p class="gk-hint">Automatic runs are scheduled every 15 minutes. Check <a href="/app/automation#rule-pm">Preventive work in Automation</a> for pauses, errors and catch-up runs.</p>`, { id: 'scheduler' })
}

const scheduleTitle = (row: Row) => row.title?.trim() || 'Untitled schedule'
const inactiveLabel = (row: Row) => row.active === 0 || row.active === false ? ' · inactive' : ''
const calendarDay = (day: string | null | undefined) => h`<span class="gk-nowrap">${showDate(day)}</span>`

export function scheduleCell(row: Row) {
  const title = scheduleTitle(row)
  const subject = row.asset_tag || row.location || row.asset_name
  const history = row.id && row.exceptions?.length
    ? h`<span class="gk-sub"><a href="#history-${row.id}">Skips and deferrals<span class="gk-visually-hidden"> for ${title}${subject ? ` · ${subject}` : ''}</span></a></span>` : ''
  return h`${row.id ? h`<span id="schedule-${row.id}" tabindex="-1">${title}</span>` : title}<span class="gk-sub">${row.checklist}${inactiveLabel(row)}</span>${history}`
}

function scheduleTarget(row: Row) {
  const tag = row.asset_tag?.trim(), name = row.asset_name?.trim(), location = row.location?.trim()
  if (!tag) return location ? `Location · ${location}` : name
  // The page keeps hyphenated tags together. Allow long ones to wrap within a phone cell.
  const parts = tag.match(/.{1,12}/gsu).map((part: string) => h`${part}<wbr>`)
  return h`${parts}${name ? ` · ${name}` : ''}`
}

// Keep the current schedule with every request, even when two visits share a title and day.
function exceptionSchedule(row: Row, first: boolean) {
  const target = scheduleTarget(row)
  const label = h`${scheduleTitle(row)}${inactiveLabel(row)}${target ? h`<span class="gk-sub gk-asset-field">${target}</span>` : ''}`
  return h`${row.id ? h`<a href="#schedule-${row.id}"${first ? h` id="history-${row.id}"` : ''}>${label}</a>` : label}
    <span class="gk-sub"><strong>Next due ${calendarDay(row.next_due_date)}</strong></span>`
}

// Schedule rows carry epoch milliseconds, but no site zone. Label the instants
// in UTC and keep their precision when two decisions fall in the same minute.
function historyTime(label: 'Requested' | 'Decided', at: number | null | undefined) {
  const instant = typeof at === 'number' ? new Date(at) : null
  if (!instant || !Number.isFinite(instant.getTime())) return h`<span class="gk-sub">${label} —</span>`
  const iso = instant.toISOString()
  const [clock, period] = showClock(iso.slice(11, 16)).split(' ')
  const seconds = instant.getTime() % 60_000 ? iso.slice(16, 23).replace(/\.000$/, '') : ''
  return h`<span class="gk-sub">${label} <time datetime="${iso}">${calendarDay(iso.slice(0, 10))}, <span class="gk-nowrap">${clock}${seconds} ${period} UTC</span></time></span>`
}

function exceptionDecision(item: Row) {
  if (!item.decision) return tag(h`<span class="gk-approval">Waiting for approval</span>`)
  const status = item.decision === 'approved' ? 'Approved' : item.decision === 'rejected' ? 'Rejected' : '—'
  return h`${tag(status)}${item.single_approver ? h` ${tag('Single-approver')}` : ''}
    ${historyTime('Decided', item.decided_at)}
    <span class="gk-sub">${item.decided_by_name ?? '—'}${item.note ? `: ${item.note}` : ''}</span>`
}

export function exceptionsCard(schedules: Row[]) {
  const rows = schedules.flatMap(row => (row.exceptions ?? []).map((item: Row, index: number) => [
    exceptionSchedule(row, index === 0),
    h`Due at request ${calendarDay(item.occurrence)}<span class="gk-sub">${item.kind === 'skip' ? 'Skip' : h`Defer to ${calendarDay(item.until)}`}</span>
      ${historyTime('Requested', item.requested_at)}`,
    h`${item.reason}<span class="gk-sub">${item.requested_by_name ?? '—'}</span>`,
    exceptionDecision(item),
  ]))
  if (!rows.length) return ''
  return card('Skips and deferrals', h`<p><strong>Next due</strong> is the current visit date on the site calendar. Only approved requests can move a visit. Compare the times under <strong>Decided</strong> (UTC).</p>
    ${table(['Schedule', 'Request', 'Reason', 'Decision'], rows, 'Skips and deferrals', { wrap: [0, 1, 2, 3] })}`, { id: 'exceptions' })
}

export function changesCard(schedules: any[], closures: SiteClosure[], actor: Actor) {
  const calendar = schedules.filter(row => row.active && (row.every_days || row.every_months))
  const manage = can(actor, 'register.manage'), assign = can(actor, 'work.assign')
  const closed = table(['Closed', 'Dates'], closures.map(row => [h`${row.label}<span class="gk-sub">${row.kind === 'holiday' ? 'Holiday' : 'Shutdown'}</span>`,
    h`${showDate(row.starts_on)}${row.ends_on !== row.starts_on ? ` to ${showDate(row.ends_on)}` : ''}${manage ? form('closure.remove', '/app/schedules', hidden('closure', row.id), 'Remove', { secondary: true, layout: 'gk-inline' }) : ''}`]), 'Closures', { wrap: [0] })
  const add = manage ? form('closure.add', '/app/schedules', h`<div class="gk-grid">${select('Kind', 'kind', [{ value: 'holiday', label: 'Holiday' }, { value: 'shutdown', label: 'Shutdown window' }])}${field('Name', 'label')}${field('From', 'startsOn', { type: 'date' })}${field('To (inclusive)', 'endsOn', { type: 'date', required: false })}</div>`, 'Add closed days', { secondary: true }) : ''
  const deferrable = calendar.filter(row => !row.closed_work)
  const defer = assign && deferrable.length ? form('schedule.defer', '/app/schedules', h`<div class="gk-grid">${select('Schedule', 'schedule', deferrable.map(row => ({ value: row.id, label: `${row.title} (due ${showDate(row.next_due_date)})` })))}${field('Defer to', 'until', { type: 'date' })}</div>${field('Reason', 'reason', { hint: 'An owner or supervisor approves it before anything moves.' })}`, 'Ask to defer', { secondary: true }) : ''
  const edits = manage ? calendar.map(row => form('schedule.edit', '/app/schedules', h`<h3 id="calendar-${row.id}">${row.title}</h3>
    ${row.recoveryDue ? h`<p><a href="/app/work/${row.closed_work}">Work due ${showDate(row.next_due_date)}</a> is already closed.
      Keep these settings and choose <b>Save change</b> to move to ${showDate(row.recoveryDue)}.</p>` : ''}
    ${hidden('schedule', row.id)}${hidden('revision', row.revision)}<div class="gk-grid">${row.every_months
    ? field('Every (months)', 'everyMonths', { type: 'number', value: row.every_months, attrs: 'min="1" max="120"' })
    : field('Every (days)', 'everyDays', { type: 'number', value: row.every_days, attrs: 'min="1" max="3660"' })}${policyFields(row)}</div>`, 'Save change', { secondary: true })) : []
  const history = schedules.some(row => row.exceptions?.length) ? h`<a href="#exceptions">Skips and deferrals</a>` : ''
  return card('Calendar', h`${closures.length ? closed : h`<p class="gk-muted">No holidays or shutdowns.</p>`}${add}${defer}${edits}<p class="gk-hint">Due dates are calendar days at the site; a due date on a closed or excluded day moves to the next allowed day. Issued work keeps its due date and checklist revision when a schedule changes.</p>`, { id: 'calendar', extra: history })
}
