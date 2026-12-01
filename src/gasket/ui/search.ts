import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { showDate } from '../dates'
import { savedSearches, searchEstate, type SearchFilters } from '../search'
import { card, checkbox, field, form, h, hidden, select, STATUS, table } from './html'
import { page } from './shell'

const PATH = '/app/search'
const PAGE_SIZE = '10'
const KINDS: Record<string, string> = {
  asset: 'Asset', work: 'Work order', request: 'Request', procedure: 'Procedure', part: 'Part', vendor: 'Vendor',
}
const kindOptions = Object.entries(KINDS).map(([value, label]) => ({ value, label }))

function searchLink(filters: SearchFilters, view: string | null, cursor?: string | null) {
  const params = new URLSearchParams(view ? { view } : Object.entries(filters).filter(([, value]) => value))
  if (cursor) params.set('cursor', cursor)
  return params.size ? `${PATH}?${params}` : PATH
}

function searchForm(filters: SearchFilters) {
  const text = (label: string, key: keyof SearchFilters, hint = '') =>
    field(label, key, { value: filters[key], required: false, attrs: 'maxlength="200"', hint })
  const date = (label: string, key: 'from' | 'to') => field(label, key, { type: 'date', value: filters[key], required: false })
  const more = ['status', 'owner', 'site', 'from', 'to', 'field', 'value'] as const
  return h`<form method="get" action="${PATH}" class="gk-form" aria-label="Search filters">
    <div class="gk-grid">
      ${select('Record type', 'kind', kindOptions, filters.kind, { required: false, blank: 'All record types' })}
      ${text('Keyword', 'q', 'Matches names, tags, serial numbers and locations.')}
      ${text('Tag', 'tag')}
      ${text('Serial number', 'serial')}
    </div>
    <details class="gk-details"${more.some(key => filters[key]) ? h` open` : ''}>
      <summary>More filters</summary>
      <div class="gk-grid">
        ${text('Status', 'status', 'Use the status code, for example open or in_service.')}
        ${text('Owner', 'owner', 'Enter an asset custodian name or a workspace member ID.')}
        ${text('Site name', 'site')}
        ${date('From date', 'from')}${date('Through date', 'to')}
        ${text('Custom field ID', 'field')}${text('Custom field value', 'value')}
      </div>
      <p class="gk-hint">Dates filter work by due date, vendors by last update and other records by creation date.</p>
    </details>
    <div class="gk-actions"><button type="submit">Search</button><a class="gk-button gk-secondary" href="${PATH}">Clear filters</a></div>
  </form>`
}

export async function searchPage(env: Bindings, actor: Actor, url: URL) {
  const query = new URL(url)
  query.searchParams.set('limit', PAGE_SIZE)
  const [result, views] = await Promise.all([searchEstate(env, actor, query), savedSearches(env, actor)])
  const view = query.searchParams.get('view')
  const activeView = views.find(saved => saved.id === view)
  const paged = query.searchParams.has('cursor')
  const { filters, total, rows, next } = result
  const saved = card('Saved views', h`
    ${views.length ? h`<ul>${views.map(saved => h`<li>
      <a href="${searchLink(filters, saved.id)}"${saved.id === view ? h` aria-current="page"` : ''}>${saved.name}</a>
      <span class="gk-muted"> · ${saved.shared ? 'Shared' : 'Private'}</span>
    </li>`)}</ul>` : h`<p>No saved views yet.</p>`}
    ${form('search.save', '/app/search?view={id}', h`
      ${hidden('filters', JSON.stringify(filters))}
      ${field('View name', 'name', { attrs: 'maxlength="100"', hint: 'Save the filters applied to these results.' })}
      ${actor.role === 'owner' ? checkbox('Share with the workspace', 'shared') : ''}
    `, 'Save view', { secondary: true })}`)
  const results = card('Results', h`
    ${activeView ? h`<p>Saved view <strong>${activeView.name}</strong></p>` : ''}
    <p role="status">${total} matching ${total === 1 ? 'record' : 'records'}.${paged || next ? ` Showing ${rows.length} on this page.` : ''}</p>
    ${rows.length ? table(['Record', 'Type', 'Tag', 'Serial number', 'Status', 'Date'], rows.map(row => [
      h`<a href="${row.href}">${row.title}</a>`, KINDS[row.kind], row.tag ?? '—', row.serial ?? '—',
      STATUS[row.status] ?? row.status.replace(/_/g, ' '), showDate(row.date),
    ]), 'Search results', { wrap: [0, 2, 3] }) : h`<p>${total ? 'No more records on this page.' : 'No records match these filters.'}</p>`}
    ${paged || next ? h`<nav class="gk-actions" aria-label="Search pages">
      ${paged ? h`<a class="gk-button gk-secondary" href="${searchLink(filters, view)}">First page</a>` : ''}
      ${next ? h`<a class="gk-button gk-secondary" href="${searchLink(filters, view, next)}" rel="next">Next page</a>` : ''}
    </nav>` : ''}`)
  return page(env, 'Search', actor, h`<h1>Search</h1>
    <div class="gk-columns"><div class="gk-col-main">${card('Filters', searchForm(filters))}</div><div class="gk-col-side">${saved}</div></div>
    ${results}`, { url })
}
