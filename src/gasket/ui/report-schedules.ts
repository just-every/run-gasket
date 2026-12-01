import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { MONTHLY_MAINTENANCE, MONTHLY_MAINTENANCE_LABEL } from '../report-packs'
import { reportPreviewAvailable, reportSchedules } from '../report-schedules'
import { teamList } from '../crew'
import { all } from '../core'
import { addMonths, showInstant } from '../dates'
import { card, field, form, h, hidden, select, table } from './html'
import { page } from './shell'
const resultLabels:Record<string,string>={accepted:'Provider accepted',excluded:'Recipient excluded',failed:'Failed',rejected:'Provider refused',uncertain:'Submission uncertain',unconfirmed:'Submission unconfirmed'}
const errorLabels:Record<string,string>={access_ended:'Report access ended',authority_changed:'Schedule or permission changed',mail_not_configured:'Mail is not configured',provider_rejected:'Provider refused the message',unexpected_response:'Provider response was uncertain',mail_submission_unconfirmed:'Submission could not be confirmed'}
const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
export async function reportSchedulesPage(env:Bindings,actor:Actor,url:URL){
  const data=await reportSchedules(env,actor)
  const edit=url.searchParams.get('edit'),r=data.schedules.find(s=>s.id===edit),filters=JSON.parse(r?.filters_json??'{}'),recipients=JSON.parse(r?.recipients_json??'[]')
  const monthly=r?r.report===MONTHLY_MAINTENANCE:url.searchParams.get('pack')===MONTHLY_MAINTENANCE
  const firstDay=r?.next_day??(monthly?addMonths(`${actor.today.slice(0,7)}-01`,1):actor.today)
  const fields=h`
    ${hidden('schedule',r?.id??'')}${hidden('revision',r?.revision??0)}
    <div class="gk-grid">
      ${field('Pack name','name',{value:r?.name??(monthly?MONTHLY_MAINTENANCE_LABEL:'')})}
      ${monthly?hidden('report',MONTHLY_MAINTENANCE):select('Report','report',['performance','reliability','availability','bad-actors','history','valuation'].map(value=>({value,label:value.replace('-',' ')})),r?.report??'performance')}
      ${monthly?'':select('Delivery day','weekday',days.map((label,value)=>({value:String(value),label})),String(r?.weekday??new Date(actor.today+'T12:00:00Z').getUTCDay()))}
      ${field('Site time','clock',{type:'time',value:r?.clock??'09:00'})}
      ${field('First delivery','firstDay',{type:'date',value:firstDay,hint:monthly?'Choose a date from the 1st through the 28th. Delivery repeats on that day each month.':''})}
      ${monthly?'':select('Team (Performance only)','team',(await teamList(env)).map(t=>({value:t.id,label:t.name})),filters.team??'',{required:false,blank:'Every team'})}
      ${monthly?'':select('Asset (required for History; no asset for Valuation)','asset',(await all(env,'SELECT id,tag FROM gk_assets ORDER BY tag')).map(a=>({value:a.id,label:a.tag})),filters.asset??'',{required:false,blank:'Every asset'})}
    </div>
    ${actor.role==='owner'?select('Delegated author','editor',data.recipients.map(p=>({value:p.id,label:p.name})),r?.editor_id??'',{required:false,blank:'Owner only'}):''}
    <fieldset><legend>Recipients</legend>${data.recipients.map(p=>h`<label class="gk-check"><input type="checkbox" name="recipients" value="${p.id}"${recipients.includes(p.id)?{html:' checked'}:''}> ${p.name}</label>`)}</fieldset>
    <label class="gk-check"><input type="checkbox" name="paused"${r?.paused?{html:' checked'}:''}>${actor.role==='owner'?'Pause delivery':'Delivery requires owner review'}</label>
    <label class="gk-check"><input type="checkbox" name="consent" required> ${actor.role==='owner'?`I authorize ${monthly?'monthly':'weekly'} email attachments to these members, subject to their access at delivery.`:'I submit this draft for owner review. Delivery remains paused until owner authorization.'}</label>`
  const settings='/app/settings/reports'
  const choosePack=actor.role==='owner'?h`<p><a href="${settings}">Schedule a weekly report</a> · <a href="${settings}?pack=${MONTHLY_MAINTENANCE}">Schedule a monthly maintenance pack</a></p>`:''
  const monthsInfo=h`<p>One email per recipient includes the PDF and CSV for the previous site-local calendar month. The pack covers PM compliance, unplanned downtime, MTTR, MTBF and downtime Pareto, with links to the source records.</p>`
  return page(env,'Scheduled reports',actor,h`<h1>Scheduled reports</h1><p class="gk-lede">Weekly packs cover the previous seven completed site days. Monthly maintenance packs cover the previous calendar month. Delivery follows the saved site clock across daylight saving.</p>${choosePack}<p>Owners authorize delivery and may name a delegated author. A delegated edit always pauses delivery until an owner reviews and authorizes it. Each recipient receives a separate report with current permissions. Original files and individual labor rates are excluded. Provider acceptance is not inbox confirmation. Failed or uncertain submissions are retained and never automatically retried.</p>
  ${card(r?(monthly?'Edit monthly maintenance pack':'Edit schedule'):actor.role==='owner'?(monthly?MONTHLY_MAINTENANCE_LABEL:'New schedule'):'Choose a delegated schedule',actor.role==='owner'||r?h`${monthly?monthsInfo:''}${form('report.schedule', monthly&&!r?`${settings}?pack=${MONTHLY_MAINTENANCE}`:settings, fields,actor.role==='owner'?'Authorize schedule':'Save for owner review')}`:'Select Edit schedule below to prepare a draft.')}
  ${table(['Pack','Delivery','State','Actions'],data.schedules.map(s=>[s.name,`${s.report===MONTHLY_MAINTENANCE?`Monthly on day ${Number(s.next_day.slice(8))}`:days[s.weekday]} ${s.clock} · ${s.zone}`,s.paused?'Paused':`Next ${s.next_day}`,h`<a href="?edit=${s.id}">Edit schedule</a>${reportPreviewAvailable(s) ? h` · <a href="/app/report-packs/${s.id}.pdf">Preview PDF</a> · <a href="/app/report-packs/${s.id}.csv">Complete CSV</a>` : h`<span class="gk-sub">Preview available when the reporting month starts.</span>`}`]),'Report schedules',{wrap:[0,1,3]})}
  <h2>Delivery results</h2>${table(['Pack period or date','Recipient','Result','Details'],data.deliveries.map(d => {
    const mailOff = d.error === 'mail_off'
    const result = mailOff ? 'Email off' : resultLabels[d.state] ?? 'Submission recorded'
    const detail = mailOff ? 'Outbound email is off' : d.error ? errorLabels[d.error] ?? d.error.replace(/_/g, ' ')
      : d.state === 'unconfirmed' ? 'Execution interrupted; provider submission is unconfirmed.' : 'Provider submission recorded'
    const needsReview = !mailOff && ['failed', 'rejected', 'uncertain', 'unconfirmed'].includes(d.state)
    return [d.occasion, d.recipient, result, h`${detail}${needsReview ? h`<span class="gk-sub">Reconcile this attempt before authorizing another submission.</span>` : ''}<span class="gk-sub">${showInstant(d.claimed_at, actor.zone)}</span>`]
  }),'Delivery results',{wrap:[1,3]})}`,{url})
}
