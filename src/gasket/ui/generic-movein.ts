import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { showDate } from '../dates'
import type { Input } from '../input'
import { genericJobs, genericReconciliation, previewGeneric } from '../movein/generic'
import { backLink, card, field, fileField, form, h, hidden, select, table } from './html'
import { page } from './shell'

export async function genericUpload(env:Bindings,actor:Actor){
  const {jobs}=await genericJobs(env,actor)
  return h`${card('Import a spreadsheet',h`<p>Use a template for assets, locations, parts, PMs or open and completed work. Source IDs and leading zeros stay intact. Historical consumption is retained without issuing stock or sending notices.</p><details><summary>Templates and upload</summary><p>${['assets','parts','locations','pms','work'].map(kind=>h`<span>${kind}: ${['csv','xls','xlsx'].map(format=>h`<a href="/app/move-in/templates/${kind}.${format}">${format.toUpperCase()} template</a> · `)}</span><br>`)}</p><form method="post" action="/app/move-in/spreadsheet-preview" enctype="multipart/form-data" class="gk-form">${select('Records in this file','entity',[{value:'work',label:'Open and completed work'},{value:'assets',label:'Assets'},{value:'parts',label:'Parts'},{value:'locations',label:'Locations'},{value:'pms',label:'Preventive schedules'}],'work')}${fileField('Spreadsheet','spreadsheet',{required:true,accept:'.csv,.xls,.xlsx'})}${select('Slash date order','dateFormat',[{value:'MDY',label:'Month first'},{value:'DMY',label:'Day first'}],'MDY')}<button type="submit">Preview spreadsheet</button></form></details>`)}
  ${jobs.length?card('Spreadsheet journal',table(['Import','Progress','Actions'],jobs.map(job=>[`${job.provider === 'upkeep' ? 'UpKeep · ' : ''}${job.filename} · ${job.entity}`,`${job.state} · ${job.checkpoint} of ${job.total}`,h`<a href="/app/move-in/reconciliation/${job.id}">Reconcile rows</a>${['applying','queued'].includes(job.state)?form('spreadsheet.job','/app/move-in',h`${hidden('job',job.id)}${hidden('action','resume')}`,'Continue import',{secondary:true,layout:'gk-inline'}):job.state==='completed'?form('spreadsheet.job','/app/move-in',h`${hidden('job',job.id)}${hidden('action','undo')}`,'Undo unchanged rows',{secondary:true,layout:'gk-inline'}):''}`]),'Spreadsheet imports',{wrap:[0,2]})):''}`
}
export async function genericPreviewPage(env: Bindings, actor: Actor, input: Input, url: URL) {
  const p = await previewGeneric(env, actor, input)
  const upkeep = p.provider === 'upkeep', upkeepPms = upkeep && p.carry.entity === 'pms'
  const title = `${p.label} preview`
  const choices = [
    ['assets', 'assetMapping', 'Asset'], ['users', 'userMapping', 'Assignee'],
    ['teams', 'teamMapping', 'Team'], ['checklists', 'checklistMapping', 'Checklist'],
    ['statuses', 'statusMapping', 'Waiting status'],
  ] as const
  const customControls = p.customMapping.map(group => h`<details><summary>Map ${group.entity} custom fields</summary>${group.columns.map(row => h`${hidden('customColumn', row.column)}${select(row.column, 'customField', group.fields.map(f => ({ value: f.id, label: `${f.name} · ${f.type}` })), row.fieldId, { required: false, blank: 'Keep in original only' })}`)}</details>`)
  const carry = Object.entries(p.carry)
  const mapping = h`<form method="post" action="/app/move-in/spreadsheet-preview" class="gk-form">
    ${carry.filter(([key]) => key !== 'defaultChecklist').map(([key, value]) => hidden(key, value))}
    ${upkeepPms ? select('Default checklist for PMs without one', 'defaultChecklist', p.mappings.checklists.map(r => ({ value: r.id, label: r.name })), p.carry.defaultChecklist, { required: false }) : ''}
    ${choices.map(([source, key, label]) => p.mappings.sources[source].map(value => h`${hidden(`${key}Source`, value)}${select(`${label}: ${value}`, `${key}Target`, p.mappings[source].map(r => ({ value: r.id, label: r.tag ? `${r.tag} · ${r.name}` : r.email ? `${r.name} · ${r.email}` : r.name })), JSON.parse(p.carry[key])[value] ?? '', { required: false, blank: 'Match the source value' })}`))}
    ${p.mappings.sources.locations.map(value => h`${hidden('locationMappingSource', value)}${field(`UpKeep location: ${value}`, 'locationMappingTarget', { value: JSON.parse(p.carry.locationMapping)[value] ?? '', required: false, hint: 'Enter the location name to use in Gasket.' })}`)}
    ${customControls}<button type="submit" class="gk-secondary">Review mappings</button></form>`
  const accepted = p.accepted.slice(0, 50).map(r => {
    const cols = [r.sourceId, r.kind === 'pms' && upkeep ? 'Calendar PM · paused' : r.kind, String(r.native.title ?? r.native.name)]
    if (!upkeep) return cols
    const n = r.native
    const detail = r.kind === 'pms'
      ? `${n.every_months ? `Every ${n.every_months} month${n.every_months === 1 ? '' : 's'}` : `Every ${n.every_days} days`} · Due ${showDate(String(n.next_due_date))}`
      : r.kind === 'open' ? `${n.waiting_status ? 'On hold' : n.status === 'in_progress' ? 'In progress' : 'Open'} · Due ${showDate(String(n.due_date))}`
      : r.kind === 'history' ? `Completed ${showDate(String(n.completedOn).slice(0, 10))}` : String(n.tag)
    return [...cols, detail]
  })
  return page(env, title, actor, h`${backLink('/app/move-in', 'Move in')}<h1>${title}</h1>
    <p class="gk-lede">${p.accepted.length} accepted · ${p.rejected.length} rejected. Nothing has been written.</p>
    ${upkeep ? h`<details><summary>Source file checksum</summary><p>${p.carry.spreadsheet_name}<br>SHA-256 <code>${p.sourceSha256}</code></p></details>` : ''}
    ${card('Rejected rows', p.rejected.length ? table(['Source', 'Reason'], p.rejected.map(r => [r.location, r.reason]), `${p.label} errors`, { wrap: [0, 1] }) : h`<p>No rows rejected.</p>`)}
    ${card('Source mapping', h`<details><summary>${upkeepPms ? 'Map assets, assignees, teams and checklists' : 'Map assets, assignees and teams'}</summary>${mapping}</details>`)}
    ${p.attention.length ? card('Attention', table(['Source', 'Detail'], p.attention.map(r => [r.location, r.reason]), 'Import attention', { wrap: [0, 1] })) : ''}
    ${p.fieldCoverage.length ? card('Fields retained in the journal', h`<p>These populated fields are available in reconciliation for the rows shown here.</p>${table(['UpKeep column', 'Accepted rows with no Gasket mapping'], p.fieldCoverage.map(item => [item.field, item.rows]), 'Journal-only fields', { wrap: [0] })}`) : ''}
    ${card('Accepted rows', table(['Source ID', 'Kind', 'Title or name', ...(upkeep ? ['Gasket values'] : [])], accepted, `Accepted ${p.label.toLowerCase()} rows`, { wrap: [0, 2] }))}
    ${card('Import scope', h`<ul>${p.gaps.map(gap => h`<li>${gap}</li>`)}</ul>`)}
    ${!upkeep || p.accepted.length ? card('Apply reviewed rows', h`<p>Correct rejected rows in your file or change source mappings and preview again. Applying retains the reviewed rejections and imports only accepted rows. Large files continue from their saved checkpoint.</p>${form('spreadsheet.apply', '/app/move-in', h`${carry.map(([key, value]) => hidden(key, value))}${hidden('fingerprint', p.fingerprint)}`, 'Apply accepted rows')}`) : ''}`, { url })
}
export async function reconciliationPage(env:Bindings,actor:Actor,url:URL,id:string){
  const result=await genericReconciliation(env,actor,id,url)
  return page(env,'Import reconciliation',actor,h`${backLink('/app/move-in','Move in')}<h1>Import reconciliation</h1>${table(['Source ID','Kind','Current imported values'],result.rows.map(r=>[String((r.value as any)?.sourceId??'Removed'),r.kind,h`<details><summary>Inspect values</summary><pre class="gk-import-values">${JSON.stringify(r.value,null,2)}</pre></details>`]),'Reconciled rows',{wrap:[0,2]})}${result.next!==null?h`<a href="?after=${result.next}">Next rows</a>`:''}`,{url})
}
