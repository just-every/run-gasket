import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { maintenanceDashboard } from '../dashboards'
import { showDate, showInstant } from '../dates'
import { currentMetricDefinitions } from '../metric-definitions'
import { card, field, form, h, hidden } from './html'
import { page } from './shell'

const PATH = '/app/dashboards'
const MEASURES = currentMetricDefinitions().filter(row => ['performance.pm-compliance', 'bad-actors.downtime'].includes(row.id))

const bar = (label: string, value: number, max: number, text: string) => h`
  <li><span>${label}</span><strong>${text}</strong><progress max="${max}" value="${value}" aria-hidden="true"></progress></li>`

export async function dashboardsPage(env: Bindings, actor: Actor, url: URL, id: string) {
  const d = await maintenanceDashboard(env, actor, url, id)
  const { from, to, compliance, downtime } = d
  const period = new URLSearchParams({ from, to })
  const range = `${showDate(from)} to ${showDate(to)}`
  const title = d.saved?.name ?? 'Maintenance dashboards'

  const filters = h`<form method="get" action="${PATH}" class="gk-form"><div class="gk-grid">
    ${field('From', 'from', { type: 'date', value: from })}${field('To', 'to', { type: 'date', value: to })}
    </div><div class="gk-actions"><button type="submit" class="gk-secondary">Show date range</button></div></form>`
  const save = form('dashboard.save', `${PATH}/{id}`, h`
    ${hidden('from', from)}${hidden('to', to)}
    ${field('Dashboard name', 'name', { attrs: 'maxlength="100"', hint: `Save this date range to your dashboards. ${range}.` })}`, 'Save dashboard')
  const saved = card('Your saved dashboards', d.dashboards.length ? h`<ul class="gk-plain-list">
    ${d.dashboards.map(row => h`<li><a href="${PATH}/${row.id}">${row.name}</a>
      <span class="gk-sub">${showDate(row.from)} to ${showDate(row.to)}</span></li>`)}
    </ul>` : h`<p class="gk-muted">You have no saved dashboards yet.</p>`)

  const { onTimePercent, onTime, denominator } = compliance
  const pm = card('PM compliance', h`
    ${onTimePercent === null ? h`<p>No preventive occurrences to measure in this date range.</p>` : h`
      <p><strong>${onTimePercent.toFixed(1)}%</strong> on time · ${onTime} of ${denominator} preventive occurrences</p>
      <ul class="gk-dashboard-bars" aria-label="Preventive occurrence outcomes">
        ${bar('On time', onTime, denominator, String(onTime))}
        ${bar('Other counted outcomes', denominator - onTime, denominator, String(denominator - onTime))}
      </ul>`}
    <p><a href="/app/performance?${period}#compliance">View PM occurrences and work orders</a></p>`, { id: 'dashboard-pm' })

  const minutes = downtime.totals.minutes
  const max = Math.max(1, downtime.byAsset[0]?.minutes ?? 0)
  const stops = card('Failure downtime', h`
    <p><strong>${minutes} min</strong> · ${downtime.totals.failures} failure stops</p>
    ${downtime.byAsset.length ? h`<ul class="gk-dashboard-bars" aria-label="Failure downtime by asset">
      ${downtime.byAsset.map(row => bar(row.label, row.minutes, max, `${row.minutes} min`))}</ul>` : ''}
    ${downtime.productionDeclared ? '' : h`<p class="gk-sub">Production hours are undeclared. All hours count as production time.</p>`}
    <p><a href="/app/bad-actors?${period}#by-asset">View downtime contributors and work orders</a></p>`, { id: 'dashboard-downtime' })

  return page(env, title, actor, h`
    ${d.saved ? h`<p><a href="${PATH}">Maintenance dashboards</a></p>` : ''}
    <h1>${title}</h1><p class="gk-lede">${d.site ?? 'Primary site'} · ${range}</p>
    ${d.saved ? '' : h`<div class="gk-columns gk-columns-even">
      ${card('Date range', h`${filters}${save}`)}${saved}
    </div>`}
    <div class="gk-columns gk-columns-even">${pm}${stops}</div>
    ${card('Measure definitions', h`<p class="gk-sub">Computed ${showInstant(d.computedAt, actor.zone)} (${actor.zone}).</p>
    <dl class="gk-pairs">${MEASURES.map(row => h`
      <div><dt>${row.name} · v${row.version}</dt><dd>${row.formula}
        <span class="gk-sub">${row.eventTime}</span><span class="gk-sub">${row.exclusions}</span>
        <span class="gk-sub">${row.freshness}</span></dd></div>`)}</dl>`)}
  `, { url })
}
