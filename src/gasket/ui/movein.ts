// Move in from MaintainX: upload, dry run, apply, and the journal with undo.
import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { showInstant } from '../dates'
import type { Input } from '../input'
import { importJobs, previewImport } from '../movein/maintainx'
import { showNumber } from '../quantity'
import { backLink, card, details, fileField, form, h, hidden, select, table, tag } from './html'
import { page } from './shell'
import { genericUpload } from './generic-movein'
import branding from '../../branding.json'

const STATE: Record<string, string> = { completed: 'Completed', undone: 'Undone', applying: 'Applying', failed: 'Failed', rolled_back: 'Rolled back', queued: 'Queued', undoing: 'Undoing', rolling_back: 'Rolling back' }

export async function moveInPage(env: Bindings, actor: Actor, url: URL) {
  const jobs = await importJobs(env, actor)
  const upload = card('Upload MaintainX exports', h`<form method="post" action="/app/move-in/preview" enctype="multipart/form-data" class="gk-form">
    ${fileField('Asset export (CSV)', 'assets', { required: true, accept: '.csv', hint: 'Reporting → Export Data → Assets, all columns.' })}
    ${fileField('Part export (CSV)', 'parts', { accept: '.csv', hint: 'Optional. Reporting → Export Data → Parts.' })}
    ${fileField('Meter reading export (CSV)', 'readings', { accept: '.csv', hint: 'Optional. Reporting → Export Data → Meter Readings, manual meters.' })}
    ${fileField('Work order export (CSV)', 'work', { accept: '.csv', hint: 'Optional. Work Orders → Export → CSV, all columns, for each date range. Eligible open work remains active. Completed work moves in as asset history.' })}
    ${fileField('Asset status export (CSV)', 'assetStatus', { accept: '.csv', hint: 'Optional. Completed Offline episodes become downtime history.' })}
    ${fileField('Maintenance plans (JSON)', 'plans', { accept: '.json', hint: 'Optional. Listed by ID in the receipt for separate schedule mapping.' })}
    ${can(actor, 'site.manage') ? fileField('MaintainX users (JSON)', 'users', { accept: '.json', hint: 'Optional. Owner only. Enrolls eligible active Full Users as maintainers without sending invitations.' }) : ''}
    ${select('Currency used by MaintainX', 'sourceCurrency', [{value: '', label: 'Use currency in file, or report unconfirmed costs'}, {value: 'USD', label: 'I confirmed the export uses US dollars'}], '', {required: false})}
    ${select('Dates in the exports', 'dateFormat', [{ value: 'MDY', label: 'Month first (MaintainX default, 04/28/2026)' }, { value: 'DMY', label: 'Day first (28/04/2026)' }], 'MDY')}
    <div class="gk-actions"><button type="submit">Dry run</button></div></form><p class="gk-hint">A dry run reads the files and writes nothing.</p>`, { id: 'upload' })
  const journal = card('Move-in journal', jobs.length ? table(['Applied', 'State'], jobs.map(job => [h`${showInstant(job.appliedAt, actor.zone)}<span class="gk-sub">${job.by ?? '—'} · ${showNumber(job.effects)} source row${job.effects === 1 ? '' : 's'}</span>`,
    h`${tag(STATE[job.state] ?? job.state)}${job.state === 'completed' ? (job.blockers.length ? h`<span class="gk-sub">Undo blocked: ${job.blockers.length} record(s) were edited or built on since</span>` : form('import.job', '/app/move-in', h`${hidden('job', job.id)}${hidden('action', 'undo')}`, 'Undo this move-in', { secondary: true, layout: 'gk-inline' }))
      : ['queued', 'applying', 'failed', 'undoing'].includes(job.state) ? form('import.job', '/app/move-in', h`${hidden('job', job.id)}${hidden('action', 'resume')}`, 'Continue move-in', { secondary: true, layout: 'gk-inline' }) : ''}`]), 'Move-ins', { wrap: [1] }) : h`<p class="gk-muted">Nothing moved in yet.</p>`, { id: 'journal' })
  return page(env, 'Move in', actor, h`<h1>Move in</h1><p class="gk-lede">Review a spreadsheet or MaintainX export before anything is written. Undo remains available until records are edited or built on.</p>${await genericUpload(env,actor)}<div class="gk-columns"><div class="gk-col-main">${upload}</div><div class="gk-col-side">${journal}</div></div>`, { url })
}

export async function previewPage(env: Bindings, actor: Actor, input: Input, url: URL) {
  const preview = await previewImport(env, actor, input)
  const labels: Record<string, string> = { asset: 'Assets', meter: 'Meters', reading: 'Readings', part: 'Parts', work: 'Work orders', member: 'People', assetStatus: 'Asset status events', plan: 'Maintenance plans' }
  const summary = table(['Record type', 'Input', 'Would create', 'Already in Gasket', 'Not carried'],
    Object.entries(preview.entities).map(([kind, count]) => [labels[kind] ?? kind, count.input, count.create, count.unchanged, count.notCarried].map(String)), 'Move-in counts')
  const apply = form('import.apply', '/app/move-in', h`${hidden('fingerprint', preview.fingerprint)}${Object.entries(preview.carry).map(([key, value]) => hidden(key, value))}`, 'Apply this move-in')
  const custom = preview.customMapping
  const mapping = custom.fields.length ? card('Asset custom fields', h`<p>Columns with a unique, exact ${branding.name} field-name match are selected automatically. Review or change the choices, then run the dry run again. A field must apply to the asset’s category.</p><details><summary>Map asset columns</summary><form method="post" action="/app/move-in/preview" class="gk-form">
    ${Object.entries(preview.carry).filter(([key]) => key !== 'customMapping').map(([key, value]) => hidden(key, value))}
    ${custom.columns.map(row => h`${hidden('customColumn', row.column)}${select(row.column, 'customField', [{ value: '', label: 'Do not carry as a custom field' }, ...custom.fields.map(f => ({ value: f.id, label: `${f.name} · ${f.type}${f.category ? ` · ${f.category}` : ''}` }))], row.fieldId, { required: false })}`)}
    <div class="gk-actions"><button type="submit" class="gk-secondary">Review mapping</button></div></form></details>`, { id: 'custom-mapping' }) : ''
  return page(env, 'Dry run', actor, h`${backLink('/app/move-in', 'Move in')}<h1>Dry run: nothing has been written</h1>${summary}${preview.unchanged ? h`<p class="gk-muted">Already moved in, unchanged: ${preview.unchanged} row${preview.unchanged === 1 ? '' : 's'}. Applying again leaves them as they are.</p>` : ''}
    ${mapping}
    ${card('Rejected rows', preview.rejected.length ? table(['Source ID', 'Where', 'Why'], preview.rejected.map(row => [row.sourceId, row.location, row.reason]), 'Rejected rows', { wrap: [1] }) : h`<p class="gk-muted">No rows rejected.</p>`, { id: 'rejected' })}
    ${card('Needs your attention', preview.attention.length ? table(['Source ID', 'Where', 'Field', 'What'], preview.attention.map(row => [row.sourceId, row.location, row.field ?? '—', row.reason]), 'Attention', { wrap: [1] }) : h`<p class="gk-muted">Nothing needs attention.</p>`, { id: 'attention' })}
    ${card('What is not carried', h`<ul class="gk-plain-list">${preview.gaps.map(gap => h`<li>${gap}</li>`)}</ul>`, { id: 'gaps' })}
    ${preview.conflicts.length ? card('Earlier import conflicts', table(['Source ID', 'Where', 'Why'],
      preview.conflicts.map(row => [row.sourceId, row.location, row.reason]), 'Previously imported records'), { id: 'conflicts' }) : ''}
    ${preview.conflicts.length ? '' : card('Apply', h`<p>Applying writes exactly this dry run. If the files change, run the dry run again.</p>${apply}${details([['Reviewed fingerprint', preview.fingerprint]])}`, { id: 'apply' })}`, { url })
}
