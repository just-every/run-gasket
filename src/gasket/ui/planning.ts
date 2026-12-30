import { resourceRecords } from '../resource-records'
import { QUALIFICATION_PROVENANCE } from '../safety'
import type { Bindings } from '../../auth.server'
import { can, requireCapability, type Actor } from '../actor'
import { planSlot } from '../planning'
import { Input } from '../input'
import { addDays, localNow, showLocal, showDate } from '../dates'
import { STATUS, area, card, checkbox, field, form, h, hidden, raw, select, table, tag, woNumber } from './html'
import { page } from './shell'

const conflictText = (conflict: string) => conflict === 'outside_shutdown_window'
  ? 'Slot must fit inside the selected shutdown window.'
  : conflict.replace(/^\w+/,code=>code.replace(/_/g,' '))

export async function planningPage(env: Bindings, actor: Actor, url: URL, settings=false) {
  if(!settings) requireCapability(actor,'work.assign')
  const data=await resourceRecords(env,actor,url)
  // The chosen day or week stays in both pages' links and saves. A record steward has no calendar.
  const period=data.canPlan?`?from=${data.from}&view=${data.days===1?'day':'week'}`:''
  const calendarPath=`/app/planning${period}`, resourcesPath=`/app/settings/resources${period}`, back=settings?resourcesPath:calendarPath
  const people=data.people.map(p=>({value:p.id,label:p.name})), orders=data.work.map(w=>({value:w.id,label:`${woNumber(w.number)} · ${w.title}`}))
  const hours=(minutes:number)=>`${Number((minutes/60).toFixed(2))} h`
  const revision=hidden('revision',data.revision)
  const controls= h`<p>${data.canPlan?h`<a href="${calendarPath}">Work calendar</a> · `:''}<a href="${resourcesPath}">Resource settings</a></p>`
  if(settings) {
    const windowForm=form('planning.window',back,h`${revision}${select('Person','member',people)}${select('Window','kind',[{value:'available',label:'Available'},{value:'absent',label:'Absent'}])}${field('Starts','starts',{type:'datetime-local'})}${field('Ends','ends',{type:'datetime-local'})}${area('Reason','reason')}`,'Record window')
    const qualForm=can(actor,'site.manage')?form('planning.qualification',back,h`${select('Person','member',people)}${field('Qualification','name')}${field('Valid through','expires',{type:'date'})}${field('Evidence reference','reference',{hint:QUALIFICATION_PROVENANCE})}${checkbox('Remind the owner in Notices','remind')}${field('Days before expiry','remindDays',{type:'number',value:'30',hint:'Only when reminders are selected. From 0 to 365 days; expiry automation must be active.'})}`,'Record qualification'):data.ownGrants.filter(g=>g.kind==='qualification').map(g=>form('planning.qualification',back,h`${hidden('member',g.target_id)}${hidden('name',g.name)}<p>${g.person} · ${g.name}</p>${field('Valid through','expires',{type:'date'})}${field('Evidence reference','reference',{hint:QUALIFICATION_PROVENANCE})}`,'Save qualification'))
    const toolForm=can(actor,'site.manage')?form('planning.tool',back,h`${revision}${field('Tool name','name')}${field('Serial or asset number','identifier')}${field('Calibration valid through','calibrationDue',{type:'date'})}`,'Register tool'):data.ownGrants.filter(g=>g.kind==='tool').map(g=>form('planning.tool',back,h`${revision}${hidden('name',g.name)}<p>${g.name}</p>${field('Serial or asset number','identifier')}${field('Calibration valid through','calibrationDue',{type:'date'})}`,'Register tool'))
    const retire=(kind:string,fields:ReturnType<typeof h>,allowed:boolean)=>allowed?form('planning.retire',back,h`${revision}${hidden('kind',kind)}${fields}${field('Retirement reason','reason')}`,'Retire record',{secondary:true}):''
    const retired=data.retired.length?card('Retired resource history',h`<p>Retirement removes planning eligibility. It is not erasure. New evidence must be recorded separately.</p>${table(['Kind','Record','Retired by','When','Reason','Action'],data.retired.map(r=>[r.kind,h`${r.snapshot.name}${r.kind==='qualification'?h`<span class="gk-sub">${r.snapshot.reference}</span><span class="gk-sub">${QUALIFICATION_PROVENANCE}</span><span class="gk-sub">Recorded expiry ${showDate(r.snapshot.expires_on)}</span>`:h`<span class="gk-sub">${r.snapshot.identifier} · Calibration valid through ${showDate(r.snapshot.calibration_due)}</span>`}`,r.retired_by_name,showLocal(localNow(actor.zone,r.retired_at)),r.reason,r.kind==='qualification'?h`<a href="/app/settings/erasure?kind=qualification&id=${r.id}">Preview erasure</a>`:'']),'Retired resources',{wrap:[1,4]})}`):''
    const renew=data.tools.length?data.tools.filter(t=>t.maintainable).map(t=>h`<details><summary>Update ${t.name}</summary>${form('planning.tool',back,h`${revision}${hidden('id',t.id)}${hidden('name',t.name)}${field('Serial or asset number','identifier',{value:t.identifier})}${field('Calibration valid through','calibrationDue',{type:'date',value:t.calibration_due})}`,'Update tool')}</details>`):''
    const stewardship=actor.role==='owner'?card('Resource stewards',h`<p>Authorize a named person for one record at ${data.siteName}. This grants creation, correction and retirement only. Planning, private documents, reminder consent and erasure retain their separate permissions.</p>
      ${form('planning.grant',back,h`${hidden('site','primary')}${hidden('revision',0)}${hidden('enabled','yes')}${select('Steward','grantee',data.stewardPeople.map(p=>({value:p.id,label:p.name})))}${select('Record kind','kind',[{value:'qualification',label:'Qualification'},{value:'tool',label:'Tool'}])}${select('Person for qualification','target',people,'',{required:false,blank:'Tool record'})}${field('Record name','name')}${field('Reason','reason')}${checkbox('I authorize this exact record scope','consent')}`,'Grant stewardship')}
      ${table(['Steward','Record','Site','State','Action'],data.grants.map(g=>[g.steward,h`${g.person?g.person+' · ':''}${g.name}`,data.siteName,g.effective?'Active':g.active?'Authority ended':'Revoked',g.active?form('planning.grant',back,h`${hidden('id',g.id)}${hidden('revision',g.revision)}${field('Revocation reason','reason')}`,'Revoke stewardship',{secondary:true}):'']),'Resource stewardship',{wrap:[1,4]})}`):''
    return page(env,'Resource settings',actor,h`<h1>Resource settings</h1>${controls}<p class="gk-lede">${data.canPlan?'Explicit availability sets capacity. Absence reduces it. Expired qualifications, missing tools and overlapping bookings block scheduling.':'Maintain the qualification and tool records the owner explicitly assigned to you.'}</p>${stewardship}
      ${data.canPlan?card('Availability and absence',h`${windowForm}${table(['Person','Window','Starts','Ends','Reason','Action'],data.windows.map(w=>[data.people.find(p=>p.id===w.member_id)?.name??'Former member',w.kind,showLocal(w.starts),showLocal(w.ends),w.reason,form('planning.window.remove',back,h`${revision}${hidden('id',w.id)}${field('Removal reason','reason')}`,'Remove window',{secondary:true})]),'Planning windows',{wrap:[4]})}`):''}
      <div class="gk-columns"><div class="gk-col-main">${card('Qualification references',h`${table(['Person','Qualification','Recorded expiry','Reference','Action'],data.qualifications.map(q=>[data.people.find(p=>p.id===q.member_id)?.name??'Former member',q.name,h`${showDate(q.expires_on)}<span class="gk-sub">${q.expired?'Expired':'In date'} (calculated)</span>`,h`${q.reference??'Reference held by the owner'}<span class="gk-sub">${QUALIFICATION_PROVENANCE}</span>${q.recorded_at?h`<span class="gk-sub">Recorded ${showLocal(localNow(actor.zone,q.recorded_at))}</span>`:''}${q.remind_days!=null?h`<span class="gk-sub">Owner reminder ${q.remind_days} days before expiry and after expiry</span>`:''}`,retire('qualification',h`${hidden('member',q.member_id)}${hidden('name',q.name)}`,q.maintainable)]),'Qualifications',{wrap:[3]})}${qualForm}`)}
      ${data.canPlan?card('Required qualifications',form('planning.requirements',back,h`${revision}${select('Work order','workOrder',orders)}${field('Qualifications, separated by commas','qualifications',{required:false,hint:'Each named qualification must be valid through the scheduled day.'})}`,'Save requirements')):''}</div>
      <div class="gk-col-side">${card('Tool register',h`${table(['Tool','Identifier','Calibration valid through','Action'],data.tools.map(t=>[t.name,t.identifier,showDate(t.calibration_due),retire('tool',hidden('id',t.id),t.maintainable)]),'Tool register',{wrap:[0,1]})}${toolForm}${renew}`)}</div></div>${retired}`,{url})
  }
  const chosen=url.searchParams.get('workOrder')||'', selected=data.work.find(w=>w.id===chosen)
  const selectedShutdown=url.searchParams.get('shutdown')||selected?.shutdown_id||''
  let preview: any=null
  if(chosen&&(url.searchParams.has('starts')||url.searchParams.has('ends'))) {
    try {preview=await planSlot(env,actor,Input.of({workOrder:chosen,starts:url.searchParams.get('starts'),ends:url.searchParams.get('ends'),shutdown:selectedShutdown,tool:url.searchParams.getAll('tool'),revision:data.revision,preview:true}))}
    catch(error) {preview={conflicts:[error instanceof Error?error.message:'preview_failed'],schedulable:false}}
  }
  const previewFields=h`${hidden('from',data.from)}${hidden('view',data.days===1?'day':'week')}${select('Work order','workOrder',orders,chosen)}
    ${select('Shutdown window','shutdown',[{value:'none',label:'No shutdown window'},...data.shutdowns.map(s=>({value:s.id,label:`${s.label} · ${showLocal(s.starts)}`}))],selectedShutdown,{required:false,blank:'Use the work order’s linked window, if any'})}
    ${field('Starts','starts',{type:'datetime-local',value:url.searchParams.get('starts')||`${data.from}T08:00`})}${field('Ends','ends',{type:'datetime-local',value:url.searchParams.get('ends')||`${data.from}T09:00`})}<fieldset><legend>Book tools</legend>${data.tools.map(t=>checkbox(`${t.name} · ${t.identifier}`,'tool',url.searchParams.getAll('tool').includes(t.id)).html.replace('value="yes"',`value="${t.id}"`)).map(s=>raw(s))}</fieldset>`
  const previewCard=card('Preview a slot',h`<p>Assign work through its work order first. Moving a slot preserves its original PM due date and policy.</p><form method="get" action="/app/planning" id="planning-preview" class="gk-form">${previewFields}<button type="submit">Preview slot</button></form>
    ${preview?h`<div id="slot-preview" role="status"><h3>${preview.schedulable?'Slot is schedulable':'Resolve constraints'}</h3>${preview.conflicts.length?h`<ul>${preview.conflicts.map((c:string)=>h`<li>${conflictText(c)}</li>`)}</ul>`:h`<p>${showLocal(preview.starts)} → ${showLocal(preview.ends)} · ${hours(preview.estimatedMinutes)}. Due date remains ${showDate(preview.pmDue)}.</p>`}
      ${preview.schedulable?form('planning.slot',back,h`${revision}${hidden('workOrder',chosen)}${hidden('starts',preview.starts)}${hidden('ends',preview.ends)}${hidden('shutdown',preview.shutdown??'none')}${url.searchParams.getAll('tool').map(id=>hidden('tool',id))}`,'Confirm slot'):''}</div>`:''}
    ${selected?.starts?form('planning.slot',back,h`${revision}${hidden('workOrder',chosen)}${hidden('remove','yes')}`,'Unschedule work',{secondary:true}):''}`)
  const dependencyCard=selected?card('Work dependencies',h`<p>${woNumber(selected.number)} · ${selected.title}</p>
    ${selected.dependencies.length?table(['Dependency','Readiness','Action'],selected.dependencies.map((d:{id:string;label:string;ready:boolean})=>[
      d.label,tag(d.ready?'Ready':'Blocked'),form('planning.dependency',`${back}&workOrder=${chosen}#work-dependencies`,
        h`${revision}${hidden('workOrder',chosen)}${hidden('remove',d.id)}`,'Remove dependency',{secondary:true})]),
      'Work dependencies',{wrap:[0]}):h`<p class="gk-muted">No predecessor or receipt dependencies.</p>`}
    ${selected.starts?h`<p>Unschedule this work to add dependencies.</p>`:h`
      ${data.predecessors.length?form('planning.dependency',`${back}&workOrder=${chosen}#work-dependencies`,
        h`${revision}${hidden('workOrder',chosen)}${select('Predecessor job','predecessor',data.predecessors.map(w=>({value:w.id,label:`${woNumber(w.number)} · ${w.title}`})), '', {blank:'Choose a job'})}`,'Add predecessor'):''}
      ${data.receipts.length?form('planning.dependency',`${back}&workOrder=${chosen}#work-dependencies`,
        h`${revision}${hidden('workOrder',chosen)}${select('Approved purchase order line','receipt',data.receipts.map(r=>({value:`${r.revision_id}:${r.line_index}`,label:`PO-${r.number} rev ${r.revision} · Line ${r.line_index+1} · ${r.description}`})), '', {blank:'Choose a parts line'})}`,'Require parts receipt'):h`<p>No approved parts lines are available to link.</p>`}`}`,
    {id:'work-dependencies'}):''
  const dates=(starts:string,ends:string)=>h`<div class="gk-grid">${field('Shutdown starts','starts',{type:'datetime-local',value:starts})}${field('Shutdown ends','ends',{type:'datetime-local',value:ends})}</div>`
  const shutdownCard=card('Shutdown windows',h`
    ${data.shutdowns.map(s=>h`<h3>${s.label}</h3><p>${showLocal(s.starts)} → ${showLocal(s.ends)}</p>
      <details><summary>Move shutdown window</summary><p>Moving the window releases its active bookings and notifies their assignees. The original slots stay in history.</p>
        ${form('planning.shutdown.move',`${back}#shutdown-windows`,h`${revision}${hidden('shutdown',s.id)}${dates(s.starts,s.ends)}${area('Reason for moving','reason')}`,'Move shutdown')}</details>
      ${data.shutdownMoves.filter(m=>m.shutdown_id===s.id).map(m=>h`<details><summary>Booking history · ${showLocal(m.previous_starts)} → ${showLocal(m.previous_ends)}</summary>
        <p>${m.moved_by_name} moved the window to ${showLocal(m.starts)} → ${showLocal(m.ends)}. ${m.reason}</p>
        ${m.bookings.length?table(['Work','Assignee','Original start','Original end'],m.bookings.map(b=>[
          h`<a href="/app/work/${b.work_order_id}">${woNumber(b.number)} · ${b.title}</a>`,b.member,showLocal(b.starts),showLocal(b.ends)]),'Original bookings',{wrap:[0]}):h`<p>No active bookings were affected.</p>`}</details>`)}`)}
    <details><summary>Publish a shutdown window</summary>${form('planning.shutdown.publish',`${back}#shutdown-windows`,
      h`${revision}${field('Shutdown name','label')}${dates(`${data.from}T08:00`,`${data.from}T12:00`)}`,'Publish shutdown')}</details>`,
    {id:'shutdown-windows'})
  const workState=(w:typeof data.work[number])=>h`${w.overdue?tag('Overdue'):''} ${tag(STATUS[w.status])}`
  const calendar=Array.from({length:data.days},(_,i)=>{
    const day=addDays(data.from,i), work=data.work.filter(w=>w.starts?.slice(0,10)===day)
    return card(showDate(day),h`<div class="planning-day" data-day="${day}" tabindex="0" aria-label="Work on ${day}">${data.windows.filter(w=>w.starts.slice(0,10)===day&&w.kind==='absent').map(w=>h`<p>${tag('Absent')} ${data.people.find(p=>p.id===w.member_id)?.name??'Former member'} · ${w.starts.slice(11)}–${w.ends.slice(11)} · ${w.reason}</p>`)}${work.length?work.map(w=>h`<article draggable="true" data-work="${w.id}" data-start="${w.starts}" data-end="${w.ends}" data-tools="${w.toolIds.join(',')}" data-shutdown="${w.shutdown_id??''}"><p><a href="/app/work/${w.id}">${woNumber(w.number)} · ${w.title}</a></p><p>${w.starts.slice(11)}–${w.ends.slice(11)} · ${data.people.find(p=>p.id===w.assignee_id)?.name??'Former member'} · ${hours(w.plannedMinutes)} · ${w.estimate_minutes?`${hours(w.estimate_minutes)} estimated`:'No estimate'}</p>${workState(w)}${w.shutdown_id?tag(data.shutdowns.find(s=>s.id===w.shutdown_id)?.label??'Shutdown'):''}${w.conflicts.map((c:string)=>h`<p class="gk-error">${conflictText(c)}</p>`)}<a href="/app/planning?from=${data.from}&view=${data.days===1?'day':'week'}&workOrder=${w.id}&starts=${encodeURIComponent(w.starts)}&ends=${encodeURIComponent(w.ends)}&shutdown=${w.shutdown_id??''}${w.toolIds.map((t:string)=>`&tool=${encodeURIComponent(t)}`).join('')}">Move or unschedule</a></article>`):h`<p class="gk-muted">No work scheduled.</p>`}</div>`)
  })
  const unscheduled=data.work.filter(w=>!w.starts||!w.assignee_id||(w.overdue&&(w.starts<`${data.from}T00:00`||w.starts>=`${data.end}T00:00`)))
  const unscheduledCard=card('Unscheduled, unassigned and overdue work',table(['Work','Assignee','Estimate','Due','State'],unscheduled.map(w=>[
    h`<a href="/app/work/${w.id}">${woNumber(w.number)} · ${w.title}</a><span class="gk-sub"><a href="${back}&workOrder=${w.id}#work-dependencies">Plan dependencies</a></span>`,
    data.people.find(p=>p.id===w.assignee_id)?.name??'Unassigned',w.estimate_minutes?hours(w.estimate_minutes):'Not estimated',showDate(w.due_date),
    h`${workState(w)}${w.shutdown_id?tag(data.shutdowns.find(s=>s.id===w.shutdown_id)?.label??'Shutdown required'):''}${w.conflicts.length?h`${tag('Blocked')}${w.conflicts.map((c:string)=>h`<span class="gk-sub">${conflictText(c)}</span>`)}`:w.dependencies.length?tag('Dependencies ready'):''}`]),
    'Unscheduled work',{wrap:[0,4]}))
  const summarize=(rows:any[])=>table(['Capacity for','Available','Unavailable','Denominator','Assigned','Productive'],rows.map(p=>[p.name,hours(p.availableMinutes),hours(p.unavailableMinutes),hours(p.capacityMinutes),hours(p.assignedMinutes),hours(p.productiveMinutes)]),'Utilization')
  return page(env,'Work calendar',actor,h`<h1>Work calendar</h1>${controls}
    ${data.work.length?'':h`<p class="gk-muted">No open work orders to plan. Check <a href="/app/schedules">Schedules</a> for visits awaiting issue and <a href="/app/board#review">Waiting for review</a> for submitted orders.</p>`}
    <form method="get" class="gk-form"><div class="gk-grid">${field('Starting day','from',{type:'date',value:data.from})}${select('Calendar view','view',[{value:'day',label:'Day'},{value:'week',label:'Week'}],data.days===1?'day':'week')}</div><button type="submit">Show calendar</button></form>
    ${card('Capacity and utilization',h`<p>Hours use the site clock. The denominator is explicit availability minus overlapping absence. Assigned hours are active booked slots; productive hours are approved wrench time. Legacy unclassified time is excluded. Missing availability gives no denominator.</p>${summarize([{name:'Site',...data.site},...data.teams,...data.utilization])}`)}
    ${shutdownCard}
    <div class="gk-columns"><div class="gk-col-main">${calendar}${unscheduledCard}</div><div class="gk-col-side">${dependencyCard}${previewCard}</div></div>`,{url,script:'/planning.js'})
}
