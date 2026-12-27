// REPORT-004: the Performance page: backlog by age with estimated hours,
// overdue and at-risk work, PM compliance with its whole denominator drilled to
// work and blockers, planned against reactive work, and schedule attainment.
import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { teamList } from '../crew'
import { showDate } from '../dates'
import { performance } from '../performance'
import { STATUS, card, field, h, select, table, tag, woNumber } from './html'
import { page } from './shell'

const OUTCOME: Record<string, string> = { on_time: 'On time', late: 'Late', overdue: 'Overdue', cancelled: 'Cancelled', skipped: 'Skipped', ungenerated: 'Not generated', pending: 'Not yet due' }
const BAND: Record<string, string> = { '0-7': '0–7 days', '8-30': '8–30 days', '31-90': '31–90 days', 'over-90': 'Over 90 days' }
const pct = (value: number | null) => value === null ? '—' : `${value.toFixed(1)}%`
const orders = (count: number) => `${count} order${count === 1 ? '' : 's'}`

type Tally = { count: number; hours: number; unestimated: number }

// The report rounds each total separately. Only the order counts tell us
// whether 0.0 represents a small estimate, missing estimates or no work.
function estimate({ count, hours, unestimated }: Tally) {
  if (!count) return '—'
  if (unestimated === count) return 'Hours unknown'
  return `${hours.toFixed(1)} h${hours === 0 ? ' (rounded down)' : ''}${unestimated ? ' · partial' : ''}`
}

const estimateRow = (label: string, row: Tally) => [label, row.count, estimate(row), row.unestimated]
const coverage = ({ count, unestimated }: Tally) => `${count - unestimated} of ${count} estimated${unestimated ? ` · ${unestimated} without an estimate` : ''}`
const risk = (label: string, rule: string, row: Tally) => h`<p><b>${label} · ${orders(row.count)}</b><span class="gk-sub">${rule}</span>
  ${row.count ? h`${estimate(row)}<span class="gk-sub">${coverage(row)}</span>` : ''}</p>`

const work = (row: any) => row ? h`<a href="/app/work/${row.id}">${woNumber(row.number)}</a> ${row.title}<span class="gk-sub">${STATUS[row.status]}${row.assignee ? ` · ${row.assignee}` : ' · not assigned'}</span>` : h`<span class="gk-muted">No work issued</span>`

export async function performancePage(env: Bindings, actor: Actor, url: URL) {
  const r = await performance(env, actor, url), teams = await teamList(env)
  // Keep the report's filters on Back, even after submitting a different team or period.
  const filters = h`<form method="get" action="/app/performance" class="gk-form gk-audit-search gk-inline" autocomplete="off">
    ${field('From', 'from', { type: 'date', value: r.from })}${field('To', 'to', { type: 'date', value: r.to })}
    <div class="gk-grid" style="flex: 1 1 15rem">${select('Team', 'team', teams.map(team => ({ value: team.id, label: `${team.name} (${team.trade})` })), r.team?.id ?? '', { required: false, blank: 'Every team' })}</div>
    <button type="submit" class="gk-secondary">Show</button></form>`

  const b = r.backlog, review = b.awaitingReview
  const total = { count: b.count, hours: b.hours, unestimated: b.unestimated.length }
  const backlog = card('Backlog', h`
    <p class="gk-big">${b.count ? estimate(total) : 'No orders'}</p>
    ${b.count ? h`<p>${coverage(total)}</p>` : ''}
    <p class="gk-sub">Open, in progress and returned orders. Only orders with estimates contribute hours.</p>
    ${b.unestimated.length ? h`<p>Missing estimates for ${b.unestimated.map((row, index) => h`${index ? ', ' : ''}<a href="/app/work/${row.id}">${woNumber(row.number)}</a>`)}</p>` : ''}`,
    { id: 'backlog', extra: tag(orders(b.count)) })
  const waiting = card('Waiting for review', h`
    <p>Submitted orders are separate from the backlog.</p>
    ${review.oldestDays !== null ? h`<p>The oldest was submitted ${review.oldestDays === 0 ? 'today' : `${review.oldestDays} day${review.oldestDays === 1 ? '' : 's'} ago`}.</p>` : ''}
    ${review.orders.length ? h`<ul class="gk-plain-list">${review.orders.map(row => h`<li>
      ${woNumber(row.number)} · ${row.title}${row.assignee ? ` · Assigned to ${row.assignee}` : ''}
    </li>`)}</ul>` : ''}`,
    { id: 'review', extra: tag(orders(review.count)) })
  const age = card('Backlog by due date and age', h`
    <div class="gk-split">
      ${risk('Overdue', 'Due before today', b.overdue)}
      ${risk('At risk', 'Not started and due today or in the next 7 days', b.atRisk)}
    </div>
    ${table(['Age since raised', 'Orders', 'Estimated hours', 'No estimate'], b.bands.map(row => estimateRow(BAND[row.band], row)), 'Backlog by age since raised', { wrap: [2] })}
    <p class="gk-sub">Leads’ estimates are rounded to one decimal place for each group, so the age bands may not add up to the backlog total.</p>`, { id: 'age' })

  const tiles = h`<ul class="gk-tiles" aria-label="Period results">${[['PM on time', pct(r.compliance.onTimePercent)], ['Schedule attainment', pct(r.attainment.percent)], ['Planned work', pct(r.mix.plannedPercent)]].map(([label, value]) => h`<li><span class="gk-tile-n">${value}</span><span>${label}</span></li>`)}</ul>`
  const c = r.compliance
  const compliance = card('PM compliance', h`<p>${c.onTime} of ${c.denominator} preventive occurrences due ${showDate(r.from)} to ${showDate(r.to)} were done on or before their due date. Late, overdue, cancelled, skipped and never-generated occurrences stay in the count${c.outcomes.pending ? `; ${c.outcomes.pending} not yet due are left out` : ''}.</p>
    ${c.occurrences.length ? table(['Due', 'Schedule', 'Outcome', 'Work and blockers'], c.occurrences.map((row: any) => [showDate(row.due_date), row.title, tag(OUTCOME[row.outcome]), h`${work(row.work)}${row.reason ? h`<span class="gk-sub">Skipped: ${row.reason}</span>` : ''}${row.blockers.map((item: any) => h`<span class="gk-sub">Blocked (${item.kind}): ${item.next_action} · ${item.owner ?? '—'} by ${showDate(item.promised_on)}</span>`)}`]), 'PM occurrences', { wrap: [1, 3] }) : h`<p class="gk-muted">No preventive work was due in this period.</p>`}`, { id: 'compliance' })
  const mix = card('Planned and reactive', h`<p class="gk-sub">The planned share uses the number of orders approved and closed in the period.</p>
    ${table(['Kind', 'Orders', 'Estimated hours', 'No estimate'], [estimateRow('Planned', r.mix.planned), estimateRow('Reactive', r.mix.reactive)], 'Planned and reactive', { wrap: [2] })}`, { id: 'mix' })
  const attainment = card('Schedule attainment', h`<p>${r.attainment.attained} of ${r.attainment.due} work orders due in the period were done by their due date.</p>${r.attainment.missed.length ? h`<ul class="gk-plain-list">${r.attainment.missed.map((row: any) => h`<li>${work(row)}<span class="gk-sub">Due ${showDate(row.due_date)}</span></li>`)}</ul>` : ''}`, { id: 'attainment' })
  return page(env, 'Performance', actor, h`<h1>Performance</h1>
    <p class="gk-lede">${r.site ?? 'The site'} · ${r.team ? `Team ${r.team.name}` : 'Every team'}</p>${filters}
    <p class="gk-lede">The team filter applies throughout. Dates filter only the <a href="#period">period results</a>.</p>
    <section aria-labelledby="current-h">
      <div class="gk-card-head"><h2 id="current-h">Current work</h2><span>As of ${showDate(r.today)}</span></div>
      <div class="gk-columns gk-columns-even">${backlog}${waiting}</div>${age}
    </section>
    <section id="period" aria-labelledby="period-h" style="scroll-margin-top: 4rem">
      <div class="gk-card-head"><h2 id="period-h">Period results</h2><span>${showDate(r.from)} to ${showDate(r.to)}</span></div>
      ${tiles}${compliance}${attainment}${mix}
    </section>`, { url })
}
