import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { harness } from './harness.mjs'

const day='2026-10-20', tomorrow='2026-10-21'
async function fixture() {
  const h=await harness({clockInstant:Date.parse('2026-10-20T16:00:00Z')}),owner=await h.owner()
  await h.api('site.configure',owner,{name:'Lake Erie Works',timezone:'America/New_York'})
  const people={},cookies={owner}
  for(const [key,role] of [['lead','lead'],['maya','maintainer'],['luis','maintainer'],['supervisor','supervisor'],['agent','agent']]) {
    people[key]=(await h.api('access.give',owner,{name:key==='maya'?'Maya Chen':key==='luis'?'Luis Ortega':'Planning lead',email:`planning-${key}@example.test`,role})).id
    cookies[key]=await h.signIn(`planning-${key}@example.test`)
  }
  const team=(await h.api('team.create',owner,{name:'Electrical',trade:'Electrical',member:[people.maya,people.luis]})).id
  const asset=(await h.api('asset.create',owner,{tag:'HV-1',name:'High voltage drive',location:'Plant room'})).id
  const view=()=>h.api(`planning?from=${day}`,owner)
  const change=async(action,body,status=200,who=owner)=>h.api(action,who,{revision:(await view()).revision,...body},status)
  const work=async(title,assignee=people.maya,extra={})=>(await h.api('workorder.create',owner,{asset,title,due:day,assignee,team,estimateHours:'2',...extra})).id
  const window=(member,date,start='08:00',end='16:00',kind='available')=>change('planning.window',{member,starts:`${date}T${start}`,ends:`${date}T${end}`,kind,reason:kind==='available'?'Published shift':'Approved leave'})
  const slot=(id,date,start,end,extra={})=>({workOrder:id,starts:`${date}T${start}`,ends:`${date}T${end}`,...extra})
  return {h,owner,people,cookies,team,asset,view,change,work,window,slot}
}

export async function shutdownPlanningJourney() {
  const {h,owner,people,cookies,view,change,work,window,slot}=await fixture()
  try {
    const path=`/app/planning?from=${day}`
    const page=async (url=path, who=cookies.lead)=>(await h.raw(url,{cookie:who})).text()
    const form=async (action,fields,back=path)=>h.submit(action,cookies.lead,{revision:(await view()).revision,...fields},back)
    for (const person of [people.maya,people.luis]) {
      await window(person,day)
      await window(person,tomorrow)
    }
    const original={label:'Press line shutdown',starts:`${day}T08:00`,ends:`${day}T12:00`}
    await change('planning.shutdown.publish',original,403,cookies.maya)
    assert.equal((await h.raw('/api/gasket/planning.shutdown.publish',{body:original})).status,401)
    assert.equal((await form('planning.shutdown.publish',original)).searchParams.get('error'),null)
    const shutdown=(await view()).shutdowns.find(s=>s.label===original.label).id
    assert.match(await page(),/Press line shutdown/)
    const plannedSite=(await h.api('site.create',owner,{name:'Another plant',timezone:'America/Chicago'})).id
    const elsewhere={'x-gasket-site':plannedSite}
    const denied=await h.raw(`/api/gasket/planning?from=${day}`,{cookie:owner,headers:elsewhere})
    assert.equal(denied.status,409)
    assert.deepEqual(await denied.json(),{error:'site_not_operational'})
    assert.equal((await h.raw('/api/gasket/planning.shutdown.move',{cookie:owner,headers:elsewhere,
      body:{...original,shutdown,reason:'Refused planned-site move',revision:(await view()).revision}})).status,409)

    const predecessor=await work('Isolate press line'), repair=await work('Replace press drive seal')
    const second=await work('Inspect guard interlock'), third=await work('Test restart alarms',people.luis)
    const unrelated=await work('Routine panel inspection',people.luis)
    const inReview=await work('Inspect coupling alignment')
    const part=(await h.api('part.create',owner,{number:'PRESS-SEAL',name:'Press drive seal',unit:'each'})).id
    const supplier=(await h.api('supplier.save',owner,{
      name:'Press Supply',contact:'Receiving Desk',email:'press-supply@example.test',phone:'+1 216 555 0124',
      street:'22 River Road',city:'Cleveland',state:'OH',zip:'44114',taxTreatment:'sales_tax',paymentTerms:'Net 30',leadDays:2,active:true
    })).id
    const costCenter=(await h.api('costcenter.save',owner,{code:'PLAN-005',name:'Press maintenance',active:true})).id
    const order=(await h.api('purchase.save',owner,{supplier,costCenter,deliveryOn:day,taxTreatment:'sales_tax',
      kind:['part'],description:['Press drive seals'],quantity:['2'],unit:['each'],unitPrice:['10.00'],reason:'Press shutdown repair'})).id
    await h.api('purchase.approve',cookies.supervisor,{order,revision:1})
    const revisionId=(await h.api(`purchase-orders/${order}`,owner)).current.id
    const manage=`${path}&workOrder=${repair}`
    assert.match(await page(manage),/Approved purchase order line/)
    assert.equal((await form('planning.dependency',{workOrder:repair,predecessor},manage)).searchParams.get('error'),null)
    assert.equal((await form('planning.dependency',{workOrder:repair,receipt:`${revisionId}:0`},manage)).searchParams.get('error'),null)
    assert.equal((await change('planning.dependency',{workOrder:predecessor,predecessor:repair},409)).error,'planning_dependency_cycle')
    const previewCancel=await h.api('workorders.bulk',cookies.lead,{
      workOrder:[predecessor,repair],version:['1','1'],action:'cancel',reason:'Preview only',preview:true
    })
    assert.match(previewCancel.rows[0].notes.join('\n'),/stays blocked until this predecessor/)
    assert.match(previewCancel.rows[1].notes.join('\n'),/Parts receipt .*blocking booking/)

    const proposal=slot(repair,day,'09:00','10:00',{shutdown})
    const conflicts=async()=> (await change('planning.slot',{...proposal,preview:true})).conflicts
    const readRepair=async()=> (await view()).work.find(w=>w.id===repair)
    const refuse=async()=> {
      assert.equal((await change('planning.slot',proposal,409)).error,'planning_conflicts')
      assert.equal((await readRepair()).starts,null)
    }
    assert.deepEqual((await readRepair()).dependencies.map(d=>d.ready),[false,false])
    const blocked=await page(manage)
    assert.match(blocked,/Predecessor must close: Isolate press line/)
    assert.match(blocked,/Parts receipt outstanding:.*Press drive seals/)
    await refuse()

    const isolation=await h.api(`work/${predecessor}`,cookies.maya)
    const submitted=await h.api('workorder.submit',cookies.maya,{workOrder:predecessor,version:isolation.version})
    assert.ok((await conflicts()).some(c=>c.startsWith('Predecessor must close')),'submission is not closure')
    await h.api('workorder.review',cookies.supervisor,{workOrder:predecessor,version:submitted.version,decision:'approve'})
    assert.deepEqual((await conflicts()).map(c=>c.split(':')[0]),['Parts receipt outstanding'])
    await refuse()

    await h.api('receipt.receive',cookies.lead,{order,revisionId,externalId:'PRESS-101',lines:[{line:0,part,quantity:'1'}]})
    const held=await h.api('receipt.receive',cookies.lead,{order,revisionId,externalId:'PRESS-102',lines:[{line:0,part,quantity:'1',quarantine:'1'}]})
    assert.match((await conflicts())[0],/1 of 2 each usable/)
    await refuse()
    const receipt=await h.api(`receipts/${held.receipt}`,cookies.lead)
    await h.api('receipt.inspect',cookies.lead,{receiptLine:receipt.lines[0].id,kind:'release',source:'quarantine',quantity:'1',reason:'Incoming inspection passed'})
    assert.deepEqual(await conflicts(),[])
    assert.match(await page(),/Dependencies ready/)
    const outside=await change('planning.slot',slot(repair,day,'12:00','13:00',{shutdown,preview:true}))
    assert.deepEqual(outside.conflicts,['outside_shutdown_window'])
    const preview=`${manage}&${new URLSearchParams({starts:proposal.starts,ends:proposal.ends,shutdown})}`
    assert.match(await page(preview),/Slot is schedulable/)
    assert.equal((await form('planning.slot',proposal)).searchParams.get('error'),null)
    const tool=(await change('planning.tool',{name:'Press test rig',identifier:'RIG-7',calibrationDue:tomorrow})).id
    await change('planning.slot',slot(second,day,'10:00','11:00',{shutdown,tool:[tool]}))
    await change('planning.slot',slot(third,day,'09:30','10:30',{shutdown}))
    await change('planning.slot',slot(unrelated,day,'11:00','12:00'))
    await change('planning.slot',slot(inReview,day,'11:00','11:30',{shutdown}))
    const reviewVersion=(await h.api('workorder.submit',cookies.maya,{workOrder:inReview,version:1})).version

    const moved={shutdown,starts:`${tomorrow}T08:00`,ends:`${tomorrow}T13:00`,reason:'Production needs an extra shift'}
    const oldRevision=(await view()).revision
    await change('planning.shutdown.move',moved,403,cookies.luis)
    assert.equal((await form('planning.shutdown.move',moved)).searchParams.get('error'),null)
    await h.api('planning.shutdown.move',cookies.lead,{...moved,revision:oldRevision},409)
    await change('planning.shutdown.move',moved)
    const after=await view(), history=after.shutdownMoves[0]
    assert.equal(after.shutdownMoves.length,1,'retry did not add another move')
    assert.equal(after.shutdowns.find(s=>s.id===shutdown).starts,moved.starts)
    assert.equal(history.previous_starts,original.starts)
    assert.equal(history.reason,moved.reason)
    assert.deepEqual(history.bookings.map(b=>[b.work_order_id,b.member_id,b.starts,b.ends,b.tools]),[
      [repair,people.maya,proposal.starts,proposal.ends,[]],
      [second,people.maya,`${day}T10:00`,`${day}T11:00`,[tool]],
      [third,people.luis,`${day}T09:30`,`${day}T10:30`,[]],
      [inReview,people.maya,`${day}T11:00`,`${day}T11:30`,[]]
    ])
    assert.ok(after.work.filter(w=>[repair,second,third].includes(w.id)).every(w=>w.starts===null&&!w.toolIds.length&&w.shutdown_id===shutdown))
    assert.equal(after.work.find(w=>w.id===unrelated).starts,`${day}T11:00`)
    await h.api('workorder.review',cookies.supervisor,{workOrder:inReview,version:reviewVersion,decision:'return',reason:'Verify alignment measurement'})
    const returned=(await view()).work.find(w=>w.id===inReview)
    assert.deepEqual([returned.status,returned.starts,returned.shutdown_id],['returned',null,shutdown])
    assert.match(await page(),/Original bookings/)
    const notices=async who=>(await h.api('notices',who)).filter(n=>n.kind==='shutdown_moved')
    for (const [who,affected] of [[cookies.maya,[repair,second,inReview]],[cookies.luis,[third]]]) {
      const received=await notices(who)
      assert.equal(received.length,1)
      assert.ok(affected.includes(received[0].work_order_id))
      assert.equal(received[0].link,`/app/work/${received[0].work_order_id}`)
      assert.match(await page('/app/notices',who),/Press line shutdown moved from/)
    }
    assert.deepEqual(await notices(cookies.lead),[])
    assert.match(await page(manage),new RegExp(`<option value="${shutdown}" selected>`))
    assert.deepEqual((await change('planning.slot',slot(repair,day,'09:00','10:00',{preview:true}))).conflicts,['outside_shutdown_window'])
    await change('planning.slot',slot(repair,day,'09:00','10:00'),409)
    await change('planning.slot',slot(repair,tomorrow,'09:00','10:00'))
    assert.equal((await readRepair()).shutdown_id,shutdown)
    assert.equal((await view()).shutdownMoves[0].bookings.find(b=>b.work_order_id===repair).starts,proposal.starts)
    await change('planning.slot',slot(repair,day,'09:00','10:00',{shutdown:'none'}))
    assert.equal((await readRepair()).shutdown_id,null,'an explicit decision can rebook outside the shutdown')
    await h.api('workorder.reopen',cookies.lead,{workOrder:predecessor,reason:'Isolation needs a fresh review'})
    await h.api('receipt.inspect',cookies.lead,{receiptLine:receipt.lines[0].id,kind:'return',source:'usable',quantity:'1',reason:'Seal sent back to supplier'})
    const noLongerReady=await readRepair()
    assert.equal(noLongerReady.starts,proposal.starts,'later blockers keep the booked slot visible')
    assert.ok(noLongerReady.conflicts.some(conflict=>conflict.startsWith('Predecessor must close')))
    assert.ok(noLongerReady.conflicts.some(conflict=>conflict.startsWith('Parts receipt outstanding')))
  } finally {await h.close()}
}

export async function qualificationPlanningJourney() {
  const f=await fixture(),{h,owner,people,cookies,asset,view,change,work,window,slot}=f
  try {
    assert.equal((await h.raw('/api/gasket/planning')).status,401)
    await h.api('planning',cookies.maya,undefined,403)
    assert.equal((await h.raw('/app/settings/resources',{cookie:cookies.maya})).status,403)
    for(const member of [people.maya,people.luis]) await window(member,day)
    const repair=await work('High voltage repair'),other=await work('Shared tool inspection',people.luis)
    const part=(await h.api('part.create',owner,{number:'HV-SEAL',name:'Drive seal',unit:'each'})).id
    await h.api('bom.revise',owner,{asset,part:[part],quantity:['1'],tool:['Insulation tester']})
    const tool=(await change('planning.tool',{name:'Insulation tester',identifier:'synthetic-gasket-1',calibrationDue:'2026-12-31'})).id
    const qualification={member:people.maya,name:'High voltage',expires:'2026-10-19',reference:'synthetic-gasket-2'}
    await h.api('planning.qualification',cookies.lead,qualification,403)
    await h.api('planning.qualification',owner,qualification)
    await change('planning.requirements',{workOrder:repair,qualifications:'High voltage'})
    assert.ok((await change('planning.slot',slot(repair,day,'10:00','12:00',{tool:[tool],preview:true}))).conflicts.includes('parts_reservation_required'))
    await h.api('part.receive',owner,{part,quantity:'4'})
    for(const workOrder of [repair,other])await h.api('workorder.reserve',owner,{workOrder,part,quantity:'1'})
    await change('planning.slot',slot(other,day,'08:00','10:00',{tool:[tool]}))
    const proposal=slot(repair,day,'08:00','10:00',{tool:[tool],preview:true})
    let preview=await change('planning.slot',proposal)
    assert.deepEqual(preview.conflicts.sort(),['qualification_required: High voltage','tool_double_booked: Insulation tester'].sort())
    const refused=await change('planning.slot',{...proposal,preview:false},409)
    assert.equal(refused.error,'planning_conflicts')
    assert.equal((await view()).work.find(w=>w.id===repair).starts,null,'a refused booking writes no slot')
    await h.api('planning.qualification',owner,{...qualification,expires:'2026-12-31'})
    preview=await change('planning.slot',{...proposal,starts:`${day}T10:00`,ends:`${day}T12:00`})
    assert.deepEqual(preview.conflicts,[],'adjacent tool bookings do not overlap')
    const resolved=slot(repair,day,'10:00','12:00',{tool:[tool]})
    await change('planning.slot',resolved)
    assert.equal((await view()).work.find(w=>w.id===repair).plannedMinutes,120)
    // Later absence and calibration changes expose conflicts on existing slots.
    await window(people.maya,day,'11:00','12:00','absent')
    assert.ok((await view()).work.find(w=>w.id===repair).conflicts.includes('person_absent'))
    await change('planning.tool',{id:tool,name:'Insulation tester',identifier:'synthetic-gasket-1',calibrationDue:'2026-10-19'})
    assert.ok((await view()).work.find(w=>w.id===repair).conflicts.includes('tool_calibration_expired: Insulation tester'))
    await change('planning.slot',slot(repair,day,'13:00','14:00',{tool:[tool]}),409)
    await change('planning.tool',{id:tool,name:'Insulation tester',identifier:'synthetic-gasket-1',calibrationDue:'2026-12-31'})
    assert.ok((await change('planning.slot',slot(repair,day,'13:00','14:00',{preview:true}))).conflicts.includes('tool_required: Insulation tester'))
    await change('planning.slot',slot(repair,day,'13:00','14:00',{tool:[tool]}))
    // A stale tab and concurrent competing bookings cannot both claim a tool.
    const third=await work('Tool claim three'),fourth=await work('Tool claim four',people.luis)
    for(const workOrder of [third,fourth])await h.api('workorder.reserve',owner,{workOrder,part,quantity:'1'})
    const rev=(await view()).revision
    const results=await Promise.all([third,fourth].map(workOrder=>h.raw('/api/gasket/planning.slot',{cookie:owner,body:{...slot(workOrder,day,'14:00','15:00',{tool:[tool]}),revision:rev}})))
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
    await h.api('planning.slot',owner,{...resolved,revision:rev},409)
    const stock=await h.api(`parts/${part}`,owner)
    await h.api('part.count',owner,{part,counted:'0',seen:stock.seen,note:'Short on shelf'})
    assert.ok((await view()).work.find(w=>w.id===repair).conflicts.includes('reserved_part_shortage'))
    await h.api('part.receive',owner,{part,quantity:'4'})
    const tradeWork=await work('Mechanical repair',people.maya,{trade:'Mechanical'})
    assert.ok((await change('planning.slot',slot(tradeWork,day,'15:00','16:00',{tool:[tool],preview:true}))).conflicts.includes('trade_required: Mechanical'))
    await h.api('team.create',owner,{name:'Mechanical',trade:'Mechanical',member:[people.maya]})
    assert.ok(!(await change('planning.slot',slot(tradeWork,day,'15:00','16:00',{tool:[tool],preview:true}))).conflicts.includes('trade_required: Mechanical'))
    assert.equal((await view()).teams.find(t=>t.name==='Mechanical').assignedMinutes,0,'a shared person does not attribute Electrical work to Mechanical')
    const assigned=(await view()).utilization.find(p=>p.id===people.maya)
    assert.equal(assigned.availableMinutes,480);assert.equal(assigned.unavailableMinutes,60);assert.equal(assigned.capacityMinutes,420)
    await h.api('workorder.assign',owner,{workOrder:repair,assignee:people.luis})
    assert.equal((await view()).work.find(w=>w.id===repair).starts,null,'a handoff releases the old person and tool booking')
    const audit=await h.api('audit',owner)
    assert.ok(JSON.stringify(audit).includes('planning.qualification'))
    await h.api('workorder.assign',owner,{workOrder:repair,assignee:people.maya})
    // Custody is enforced by both write doors; planning reads expose only needed facts.
    const leadView=await h.api(`planning?from=${day}`,cookies.lead)
    assert.equal(leadView.qualifications.find(q=>q.member_id===people.maya).reference,undefined)
    assert.equal(leadView.qualifications.find(q=>q.member_id===people.maya).provenance,'Owner-entered reference — not verified by Gasket with the issuing body.')
    assert.deepEqual(leadView.retired,[])
    const leadPage=await (await h.raw(`/app/settings/resources?from=${day}`,{cookie:cookies.lead})).text()
    assert.ok(!leadPage.includes(qualification.reference),'planning access does not disclose owner-held reference text')
    assert.ok(!JSON.stringify(leadView.people).includes('@example.test'),'planning people omit private contacts')
    const retirement={kind:'qualification',member:people.maya,name:'High voltage',reason:'Evidence withdrawn'}
    for(const who of [cookies.lead,cookies.maya,cookies.supervisor,cookies.agent]) {
      await h.api('planning.qualification',who,{...qualification,expires:'2027-01-01'},403)
      await change('planning.tool',{name:'Forbidden tool',identifier:'synthetic-gasket-9',calibrationDue:'2027-01-01'},403,who)
      await change('planning.tool',{id:tool,name:'Insulation tester',identifier:'synthetic-gasket-9',calibrationDue:'2027-01-01'},403,who)
      await change('planning.retire',retirement,403,who)
      const denied=await h.submit('planning.retire',who,{...retirement,revision:(await view()).revision},'/app/settings/resources')
      assert.equal(denied.searchParams.get('error'),'forbidden')
    }
    const beforeRetirement=await view(), oldQualification=beforeRetirement.qualifications.find(q=>q.member_id===people.maya)
    await change('planning.retire',{...retirement,reason:''},400)
    await h.api('planning.retire',owner,{...retirement,revision:beforeRetirement.revision-1},409)
    assert.deepEqual((await view()).qualifications,beforeRetirement.qualifications,'failed retirement preserves evidence')
    const retiredForm=await h.submit('planning.retire',owner,{...retirement,revision:beforeRetirement.revision},'/app/settings/resources')
    assert.equal(retiredForm.searchParams.has('error'),false)
    const retiredQualification=(await view()).retired.find(r=>r.kind==='qualification')
    assert.equal(retiredQualification.snapshot.reference,qualification.reference)
    assert.equal(retiredQualification.snapshot.record_id,oldQualification.record_id)
    assert.equal(retiredQualification.retired_by,(await h.api('me',owner)).id)
    assert.equal(retiredQualification.reason,'Evidence withdrawn')
    assert.equal(retiredQualification.retired_at,Date.parse('2026-10-20T16:00:00Z'))
    assert.deepEqual((await change('planning.slot',slot(repair,day,'13:00','14:00',{tool:[tool],preview:true}))).conflicts,['qualification_required: High voltage'])
    await change('planning.slot',slot(repair,day,'13:00','14:00',{tool:[tool],override:true}),409)
    await h.api('planning.qualification',owner,{...qualification,expires:'2026-12-31'})
    assert.notEqual((await view()).qualifications.find(q=>q.member_id===people.maya).record_id,oldQualification.record_id,'replacement is new evidence')
    await change('planning.slot',slot(repair,day,'13:00','14:00',{tool:[tool]}))
    const oldBookings=(await view()).work.filter(w=>w.toolIds.includes(tool)).map(w=>w.id).sort()
    assert.deepEqual(oldBookings,[repair,other,[third,fourth][results.findIndex(r=>r.status===200)]].sort(),'the retained booking fixture is the exact occupied set')
    await change('planning.retire',{kind:'tool',id:tool,reason:'Tool withdrawn from service'})
    const retiredTool=(await view()).retired.find(r=>r.kind==='tool')
    assert.deepEqual(retiredTool.snapshot.bookings.map(b=>b.work_order_id).sort(),oldBookings)
    assert.equal(retiredTool.snapshot.identifier,'synthetic-gasket-1')
    assert.equal((await view()).tools.some(t=>t.id===tool),false)
    assert.ok((await view()).work.find(w=>w.id===repair).conflicts.includes('tool_required: Insulation tester'))
    assert.equal((await change('planning.slot',slot(repair,day,'13:00','14:00',{tool:[tool],override:true}),409)).error,'planning_conflicts')
    await change('planning.tool',{id:tool,name:'Insulation tester',identifier:'synthetic-gasket-1',calibrationDue:'2026-12-31'},404)
    const replacement=(await change('planning.tool',{name:'Insulation tester',identifier:'synthetic-gasket-3',calibrationDue:'2026-12-31'})).id
    assert.notEqual(replacement,tool)
    await change('planning.slot',slot(repair,day,'13:00','14:00',{tool:[replacement]}))
    assert.deepEqual((await view()).work.find(w=>w.id===repair).conflicts,[])
    const retirementAudit=(await h.api('audit?action=planning.retire',owner)).rows
    assert.equal(retirementAudit.length,2)
    assert.ok(retirementAudit.every(row=>row.actor===retiredQualification.retired_by&&row.role==='owner'&&row.site==='Lake Erie Works'))
    assert.deepEqual(retirementAudit.map(row=>JSON.parse(row.detail).kind).sort(),['qualification','tool'])
    const correctionAudit=(await h.api('audit?action=planning.qualification',owner)).rows
    assert.equal(correctionAudit.find(row=>JSON.parse(row.detail).previous?.expires_on==='2026-10-19')!==undefined,true,'correction retains prior expiry')
    const afterLead=await h.api(`planning?from=${day}`,cookies.lead)
    assert.deepEqual(afterLead.retired,[],'retired private evidence remains owner-only')
    // The real scheduler uses the pinned site clock, opt-in and current expiry grant.
    const reminderReference={member:people.luis,name:'Switchgear training',expires:'2026-10-21',reference:'synthetic-gasket-renewal'}
    const reminders=async who=>(await h.api('notices',who)).filter(n=>n.kind==='qualification_expiry')
    const tick=date=>h.scheduled('*/15 * * * *',Date.parse(`${date}T16:00:00Z`))
    await h.api('planning.qualification',owner,reminderReference)
    await tick(day)
    assert.deepEqual(await reminders(owner),[],'no reminders without owner opt-in')
    const noConsentJob=(await h.api('/automation/jobs',owner)).jobs.find(j=>j.rule_id==='expiry')
    assert.ok(noConsentJob.input.qualificationReminders,'expiry job retains qualification inputs including absence of consent')
    const noConsent=noConsentJob.input.qualificationReminders.qualifications.find(q=>q.name===reminderReference.name)
    assert.equal(noConsent.consent,0)
    assert.equal(noConsent.remind_days,null,'the retained input records absence of owner consent')
    const reminderIdentity=(await view()).qualifications.find(q=>q.name===reminderReference.name).record_id
    await h.api('planning.qualification',owner,{...reminderReference,remind:true,remindDays:1})
    assert.equal((await view()).qualifications.find(q=>q.name===reminderReference.name).record_id,reminderIdentity)
    await tick('2026-10-19')
    assert.deepEqual(await reminders(owner),[],'nothing before the selected lead window')
    await tick(day);await tick(day);await tick('2026-10-21')
    assert.deepEqual((await reminders(owner)).map(n=>n.stage),['due'],'the inclusive expiry day is due, with no duplicate')
    assert.ok((await reminders(owner))[0].text.includes('Switchgear training for Luis Ortega expires on 2026-10-21'))
    const retained=(await h.api('/automation/jobs',owner)).jobs.find(j=>j.output?.notices.some(n=>n.kind==='qualification_expiry'))
    assert.ok(retained,'a qualification reminder has a retained execution')
    const source=retained.input.qualificationReminders.qualifications.find(q=>q.record_id===reminderIdentity)
    assert.deepEqual(source,{member_id:people.luis,name:'Switchgear training',record_id:reminderIdentity,expires_on:'2026-10-21',remind_days:1,consent:1,person:'Luis Ortega'})
    assert.equal(retained.input.day,day)
    assert.deepEqual(retained.input.qualificationReminders.owners.map(o=>o.id),[retained.output.notices.find(n=>n.kind==='qualification_expiry').recipient_id])
    assert.ok(!JSON.stringify(retained.input.qualificationReminders).includes(reminderReference.reference),'execution retains necessary facts without the private reference')
    for(const who of [cookies.lead,cookies.supervisor]) {
      const limited=await h.api(`/automation/jobs?job=${retained.id}`,who)
      assert.equal(limited.input.qualificationReminders,undefined,'qualification reminder inputs remain owner-held')
      assert.ok(!limited.output.notices.some(n=>n.kind==='qualification_expiry'),'qualification reminder outputs remain owner-held')
      assert.ok(!(await h.api('automation',who)).jobs.some(j=>j.output?.notices?.some(n=>n.kind==='qualification_expiry')))
    }
    const chaseGrant=(await h.api('automation',owner)).rules.find(r=>r.id==='chase')
    await h.api('automation.control',owner,{rule:'chase',revision:chaseGrant.revision,paused:true,reason:'Isolate qualification notice accounting'})
    const countBefore=(await h.api('automation',owner)).delivery.inApp.stored
    const expiryRule=async()=>(await h.api('automation',owner)).rules.find(r=>r.id==='expiry')
    await h.api('automation.control',owner,{rule:'expiry',revision:(await expiryRule()).revision,paused:true,reason:'Pause qualification reminders'})
    await tick('2026-10-22')
    assert.deepEqual((await reminders(owner)).map(n=>n.stage),['due'],'paused expiry automation produces no expired notice')
    await h.api('automation.control',owner,{rule:'expiry',revision:(await expiryRule()).revision,paused:false,reason:'Resume qualification reminders'})
    await tick('2026-10-22');await tick('2026-10-22')
    assert.deepEqual((await reminders(owner)).map(n=>n.stage).sort(),['due','expired'])
    assert.equal((await h.api('automation',owner)).delivery.inApp.stored,countBefore+1,'health counts the stored expired qualification notice')
    assert.ok((await reminders(owner)).find(n=>n.stage==='expired').text.includes('expired on 2026-10-21. Review renewal evidence.'))
    for(const who of [cookies.lead,cookies.maya,cookies.luis,cookies.supervisor,cookies.agent])assert.deepEqual(await reminders(who),[],'personal renewal notices are owner-only')
    await h.api('planning.qualification',owner,{...reminderReference,expires:'2026-12-01',remind:true,remindDays:1})
    await tick('2026-10-22')
    assert.deepEqual(await reminders(owner),[],'renewal replaces stale active notices without renewing evidence automatically')
    await tick('2026-11-30')
    assert.deepEqual((await reminders(owner)).map(n=>n.stage),['due'],'renewed reference has its own reminder occasion')
    assert.ok((await reminders(owner))[0].text.includes('expires on 2026-12-01'))
    // Qualification erasure uses the ordinary retention and form doors.
    const disposable={member:people.luis,name:'Unused training',expires:'2026-10-21',reference:'synthetic-gasket-private-qualification'}
    await h.api('planning.qualification',owner,{...disposable,remind:true,remindDays:1})
    await tick(day)
    await h.api('planning.qualification',owner,{...disposable,reference:'synthetic-gasket-corrected-qualification',remind:true,remindDays:1})
    await tick(day)
    await change('planning.retire',{kind:'qualification',member:people.luis,name:disposable.name,reason:'Unused evidence withdrawn'})
    const resource=(await view()).retired.find(r=>r.snapshot.name===disposable.name).id
    const previewErasure=()=>h.api(`retention-preview?kind=qualification&id=${resource}`,owner)
    const erase=(extra={},status=200)=>h.api('qualification.erase',owner,{id:resource,revision:0,confirm:true,...extra},status)
    for(const who of [cookies.lead,cookies.maya,cookies.luis,cookies.supervisor,cookies.agent]) {
      await h.api(`retention-preview?kind=qualification&id=${resource}`,who,undefined,403)
      await h.api('qualification.erase',who,{id:resource,confirm:true,revision:(await view()).revision},403)
      await h.api('retention.hold',who,{kind:'qualification',id:resource,revision:0,held:true,reason:'Unauthorized'},403)
      assert.equal((await h.submit('qualification.erase',who,{id:resource,confirm:'yes',revision:(await view()).revision})).searchParams.get('error'),'forbidden')
    }
    let deletion=await previewErasure()
    assert.equal(deletion.eligible,true)
    assert.deepEqual(deletion.qualification,{name:'Unused training',person:'Luis Ortega'})
    assert.deepEqual((({reminderInputs,...counts})=>counts)(deletion.dependencies),{retiredQualifications:1,auditDetails:3,reminders:2,safetySignoffs:0,repairPlans:0,stewardship:0,releasedHolds:0,legacyNotices:0})
    assert.ok(deletion.dependencies.reminderInputs>0,'preview identifies retained reminder captures')
    assert.equal((await h.raw('/api/gasket/qualification.erase',{body:{id:resource,confirm:true,revision:deletion.revision}})).status,401)
    await erase({revision:deletion.revision-1},409)
    await erase({revision:deletion.revision,confirm:false},400)
    const minimum=await h.api('retention.policy',owner,{kind:'maintenance_records',minimumDays:1,revision:0,reason:'Retain qualification evidence'})
    assert.equal((await previewErasure()).eligible,false)
    assert.ok((await previewErasure()).blockers.some(b=>b.code==='minimum_age'))
    assert.equal((await erase({revision:deletion.revision},409)).error,'qualification_retained')
    await h.api('retention.policy',owner,{kind:'maintenance_records',minimumDays:0,revision:minimum.revision,reason:'Release minimum age'})
    for(const [kind,id] of [['user',people.luis],['user',(await h.api('me',owner)).id],['qualification',resource]]) {
      const held=await h.api('retention.hold',owner,{kind,id,revision:0,held:true,reason:kind==='qualification'?disposable.reference:'Preserve qualification evidence'})
      assert.ok((await previewErasure()).blockers.some(b=>b.code==='hold'&&b.id===id))
      assert.equal((await previewErasure()).eligible,false)
      await erase({revision:deletion.revision},409)
      assert.ok((await view()).retired.some(r=>r.id===resource),'refusal preserves private evidence')
      await h.api('retention.hold',owner,{kind,id,revision:held.revision,held:false,reason:'Release qualification evidence'})
    }
    const personalMinimum=await h.api('retention.policy',owner,{kind:'users',minimumDays:1,revision:0,reason:'Retain personal qualification references'})
    assert.equal((await previewErasure()).eligible,false,'personal-data minimum also protects qualifications')
    await erase({revision:deletion.revision},409)
    await h.api('retention.policy',owner,{kind:'users',minimumDays:0,revision:personalMinimum.revision,reason:'Release personal-data minimum'})
    await h.api('planning.qualification',owner,disposable)
    deletion=await previewErasure()
    assert.equal(deletion.eligible,false,'an active replacement protects the whole correction family')
    await erase({revision:deletion.revision},409)
    await change('planning.retire',{kind:'qualification',member:people.luis,name:disposable.name,reason:'Replacement also withdrawn'})
    deletion=await previewErasure()
    assert.equal(deletion.dependencies.retiredQualifications,2)
    assert.equal(deletion.dependencies.auditDetails,7)
    const result=await h.submit('qualification.erase',owner,{id:resource,revision:deletion.revision,confirm:'yes'},'/app/settings/resources')
    assert.equal(result.searchParams.has('error'),false)
    const erased=await previewErasure()
    assert.deepEqual(erased.result.removed,{retiredQualifications:2,reminders:2})
    assert.equal(erased.result.anonymized.auditDetails,7)
    assert.equal(erased.result.anonymized.releasedHolds,1)
    assert.ok(erased.result.anonymized.reminderInputs>0)
    assert.ok(!JSON.stringify((await h.api('/automation/jobs',owner)).jobs).includes(disposable.name),'retained scheduler captures no longer expose erased references')
    assert.deepEqual((await erase()).result,erased.result,'repeat erasure returns the durable result')
    const erasedPage=await (await h.raw('/app/settings/resources',{cookie:owner})).text()
    assert.ok(!erasedPage.includes('synthetic-gasket-private-qualification')&&!erasedPage.includes('synthetic-gasket-corrected-qualification'))
    const auditAfter=(await h.api('audit',owner)).rows
    assert.ok(!JSON.stringify(auditAfter).includes(disposable.reference))
    const anonymized=auditAfter.filter(r=>['planning.qualification','planning.retire'].includes(r.action)&&r.detail==='{}')
    assert.equal(anonymized.length,5)
    assert.ok(anonymized.every(r=>r.actor===(auditAfter.find(a=>a.action==='qualification.erase')).actor&&r.role==='owner'&&r.site==='Lake Erie Works'&&r.at))
    assert.ok((await view()).retired.some(r=>r.kind==='tool'),'erasure preserves the tool register history')
    await h.api('planning.qualification',owner,{...disposable,name:'Race training'})
    await change('planning.retire',{kind:'qualification',member:people.luis,name:'Race training',reason:'Unused race evidence'})
    const raceResource=(await view()).retired.find(r=>r.snapshot.name==='Race training').id
    const racingRevision=(await view()).revision
    // Read each reply as it arrives: an unread body can be discarded while later requests run.
    const raced=await Promise.all([
      h.raw('/api/gasket/retention.hold',{cookie:owner,body:{kind:'qualification',id:raceResource,revision:0,held:true,reason:'Preserve concurrent evidence'}}),
      h.raw('/api/gasket/qualification.erase',{cookie:owner,body:{id:raceResource,revision:racingRevision,confirm:true}}),
    ].map(async reply=>{const response=await reply;return {status:response.status,body:await response.json()}}))
    assert.deepEqual(raced.map(r=>r.status).sort(),[200,409],'hold and erasure cannot both win')
    const racePreview=await h.api(`retention-preview?kind=qualification&id=${raceResource}`,owner)
    if(raced[0].status===200) {
      assert.equal(racePreview.erased,false);assert.equal(racePreview.eligible,false)
      assert.equal((await view()).retired.find(r=>r.id===raceResource).snapshot.reference,disposable.reference)
      const held=raced[0].body
      await h.api('retention.hold',owner,{kind:'qualification',id:raceResource,revision:held.revision,held:false,reason:'Race evidence inspected and released'})
      await h.api('qualification.erase',owner,{id:raceResource,revision:(await view()).revision,confirm:true})
    } else assert.equal(racePreview.erased,true)
    if(process.env.PLANNING_SCREENSHOTS) await browserProof(f,'resources')
    // Named stewardship is independent of planning and private-document access.
    const grantInput={grantee:people.luis,site:'primary',kind:'qualification',target:people.maya,name:'Stewarded voltage',revision:0,enabled:true,consent:true,reason:'Maintain this training reference'}
    for(const cookie of [cookies.lead,cookies.maya,cookies.luis,cookies.supervisor,cookies.agent]) await h.api('planning.grant',cookie,grantInput,403)
    await h.api('planning.grant',owner,{...grantInput,consent:false},400)
    const plannedSite=(await h.api('site.create',owner,{name:'Planned workshop',timezone:'UTC'})).id
    await h.api('planning.grant',owner,{...grantInput,site:plannedSite},409)
    const grant=(await h.api('planning.grant',owner,grantInput)).id
    await h.api('planning.grant',owner,grantInput,409)
    const stewarded={member:people.maya,name:grantInput.name,expires:'2026-12-31',reference:'synthetic-gasket-stewarded-reference'}
    await h.api('planning.qualification',cookies.luis,stewarded)
    await h.api('planning.qualification',cookies.luis,{...stewarded,expires:'2027-01-31',reference:'synthetic-gasket-stewarded-correction'})
    await h.api('planning.qualification',cookies.luis,{...stewarded,member:people.luis},403)
    await h.api('planning.qualification',cookies.luis,{...stewarded,remind:true,remindDays:1},403)
    await h.api('planning.qualification',cookies.luis,{...stewarded,name:'Other voltage'},403)
    await h.api('planning',cookies.luis,undefined,403)
    await h.api('members',cookies.luis,undefined,403)
    await h.api('retention.policy',cookies.luis,{kind:'users',revision:0,minimumDays:0,reason:'Forbidden'},403)
    const scoped=await h.api('resource-records',cookies.luis)
    assert.deepEqual(scoped.people.map(p=>p.id),[people.maya])
    assert.deepEqual(scoped.qualifications.map(q=>q.name),[grantInput.name])
    assert.ok(!JSON.stringify(scoped).includes('@'))
    assert.equal(scoped.qualifications[0].reference,undefined,'upkeep does not grant private original references')
    assert.deepEqual(scoped.work,[],'upkeep does not grant work planning')
    const retiredBySteward=await h.submit('planning.retire',cookies.luis,{kind:'qualification',member:people.maya,name:grantInput.name,reason:'Withdraw stewarded evidence',revision:(await view()).revision},'/app/settings/resources')
    assert.equal(retiredBySteward.searchParams.has('error'),false)
    const stewardHistory=(await view()).retired.find(r=>r.snapshot.name===grantInput.name)
    assert.equal(stewardHistory.retired_by,people.luis)
    await h.api(`retention-preview?kind=qualification&id=${stewardHistory.id}`,cookies.luis,undefined,403)
    await h.api('qualification.erase',cookies.luis,{id:stewardHistory.id,confirm:true,revision:(await view()).revision},403)
    await h.api('planning.qualification',cookies.luis,stewarded)
    const toolGrant=(await h.api('planning.grant',owner,{...grantInput,kind:'tool',target:'',name:'Stewarded gauge'})).id
    const scopedTool={name:'Stewarded gauge',identifier:'synthetic-gasket-stewarded-tool',calibrationDue:'2027-01-31',revision:(await view()).revision}
    const stewardsTool=(await h.api('planning.tool',cookies.luis,scopedTool)).id
    await h.api('planning.tool',cookies.luis,{...scopedTool,id:stewardsTool,identifier:'synthetic-gasket-corrected-tool',revision:(await view()).revision})
    await h.api('planning.tool',cookies.luis,{...scopedTool,name:'Other gauge',revision:(await view()).revision},403)
    await h.api('planning.retire',cookies.luis,{kind:'tool',id:stewardsTool,reason:'Withdraw gauge',revision:(await view()).revision})
    const grantAudit=(await h.api('audit?action=planning.qualification',owner)).rows.filter(a=>a.actor===people.luis)
    assert.equal(grantAudit.length,3)
    assert.ok(grantAudit.every(a=>a.role==='maintainer'&&a.site==='Lake Erie Works'))
    if(process.env.PLANNING_SCREENSHOTS) await stewardBrowserProof(f)
    const revoke=await h.submit('planning.grant',owner,{id:grant,revision:1,reason:'Stewardship ended'},'/app/settings/resources')
    assert.equal(revoke.searchParams.has('error'),false)
    await h.api('planning.qualification',cookies.luis,stewarded,403)
    await h.api('planning.retire',cookies.luis,{kind:'qualification',member:people.maya,name:grantInput.name,reason:'Forbidden',revision:(await view()).revision},403)
    const beforeRevoked=(await view()).qualifications
    const failedRegrant=await h.api('planning.grant',owner,{id:grant,revision:2,enabled:true,reason:'Cannot revive an old grant'},409)
    assert.equal(failedRegrant.error,'new_grant_required')
    assert.deepEqual((await view()).qualifications,beforeRevoked)
    await h.api('planning.grant',owner,{id:toolGrant,revision:1,enabled:false,reason:'Tool stewardship ended'})
    assert.equal((await h.raw('/app/settings/resources',{cookie:cookies.luis})).status,403,'revocation removes the steward settings door in the same session')
    await change('planning.retire',{kind:'qualification',member:people.maya,name:grantInput.name,reason:'Retired after stewardship'})
    const scopedRetired=(await view()).retired.find(r=>r.snapshot.name===grantInput.name)
    const scopedPreview=await h.api(`retention-preview?kind=qualification&id=${scopedRetired.id}`,owner)
    assert.equal(scopedPreview.eligible,true)
    assert.equal(scopedPreview.dependencies.stewardship,1)
    const stewardHold=await h.api('retention.hold',owner,{kind:'user',id:people.luis,revision:2,held:true,reason:'Preserve steward evidence'})
    assert.equal((await h.api(`retention-preview?kind=qualification&id=${scopedRetired.id}`,owner)).eligible,false,'a steward hold protects attributed qualification evidence')
    await h.api('qualification.erase',owner,{id:scopedRetired.id,revision:scopedPreview.revision,confirm:true},409)
    await h.api('retention.hold',owner,{kind:'user',id:people.luis,revision:stewardHold.revision,held:false,reason:'Release steward evidence'})
    const scopedErasure=await h.api('qualification.erase',owner,{id:scopedRetired.id,revision:scopedPreview.revision,confirm:true})
    assert.equal(scopedErasure.result.anonymized.stewardship,1)
    assert.ok(!JSON.stringify(await h.api('resource-records',owner)).includes(grantInput.name),'erasure removes the qualification scope from retained grants')
    assert.ok(!JSON.stringify((await h.api('audit',owner)).rows).includes(grantInput.name),'erasure anonymizes grant and stewardship audit copies')
    // A membership lifecycle cannot revive a previously issued record grant.
    await h.api('planning.grant',owner,{...grantInput,name:'Membership-bound training'})
    await h.api('access.end',owner,{member:people.luis})
    await h.api('access.give',owner,{name:'Luis Ortega',email:(await h.api('members',owner)).find(p=>p.id===people.luis).email,role:'maintainer'})
    const reinstated=await h.signIn((await h.api('members',owner)).find(p=>p.id===people.luis).email)
    await h.api('planning.qualification',reinstated,{...stewarded,name:'Membership-bound training'},403)
    const endedGrant=(await h.api('resource-records',owner)).grants.find(g=>g.name==='Membership-bound training')
    assert.equal(endedGrant.effective,0)


  } finally {await h.close()}
}

export async function calendarPlanningJourney() {
  const f=await fixture(),{h,owner,people,cookies,view,change,work,window,slot,asset}=f
  try {
    await window(people.maya,day);await window(people.luis,day)
    await window(people.maya,tomorrow);await window(people.luis,tomorrow)
    const repairs=[]
    for(let i=0;i<5;i++) repairs.push(await work(`Repair ${i+1}`,i<3?people.maya:people.luis,{due:'2026-10-19'}))
    for(const [i,id] of repairs.entries())await change('planning.slot',slot(id,day,`${8+(i%3)*2}:00`.padStart(5,'0'),`${10+(i%3)*2}:00`,{}))
    const unassigned=await work('Awaiting assignment','')
    const initial=await h.api(`planning?from=${day}&view=day`,owner)
    assert.equal(initial.site.capacityMinutes,960,'two eight-hour shifts give the 16-hour team window')
    assert.equal(initial.teams.find(t=>t.name==='Electrical').capacityMinutes,960)
    assert.equal(initial.site.assignedMinutes,600,'five two-hour repairs')
    assert.ok(initial.work.find(w=>w.id===unassigned).assignee_id===null)
    assert.ok(initial.work.find(w=>w.id===repairs[0]).overdue)
    await window(people.maya,day,'08:00','16:00','absent')
    const absent=await h.api(`planning?from=${day}&view=day`,owner)
    assert.equal(absent.site.capacityMinutes,480);assert.equal(absent.site.unavailableMinutes,480)
    assert.equal(absent.work.filter(w=>w.conflicts.includes('person_absent')).length,3)
    const clash=await change('planning.slot',slot(repairs[1],tomorrow,'08:00','10:00'))
    assert.ok(clash.id)
    const conflict=await change('planning.slot',slot(repairs[0],tomorrow,'08:00','10:00',{preview:true}))
    assert.ok(conflict.conflicts.includes('person_double_booked'))
    const checklist=(await h.api('checklist.create',owner,{name:'Drive PM',items:['Inspect guard']})).id
    const schedule=(await h.api('schedule.create',owner,{asset,checklist,title:'Drive PM',everyDays:30,firstDue:day,assignee:people.luis})).id
    const pm=(await h.api('workorders.generate',owner,{})).created.find(w=>w.schedule===schedule)
    assert.ok(pm,'PM issued through scheduler door')
    const dueBefore=await h.api(`work/${pm.id}`,owner),scheduleBefore=(await h.api('schedules',owner)).find(s=>s.id===schedule)
    await change('planning.slot',slot(pm.id,tomorrow,'12:00','13:00'))
    const dueAfter=await h.api(`work/${pm.id}`,owner),scheduleAfter=(await h.api('schedules',owner)).find(s=>s.id===schedule)
    assert.equal(dueAfter.due_date,dueBefore.due_date)
    assert.equal(scheduleAfter.next_due_date,scheduleBefore.next_due_date)
    assert.equal(scheduleAfter.cadence,scheduleBefore.cadence)
    // Productive time is retained separately from reservations and availability.
    const current=await h.api(`work/${repairs[0]}`,cookies.maya)
    await h.api('workorder.time',cookies.maya,{workOrder:repairs[0],version:current.version,workedOn:day,minutes:45,note:'Drive repair'})
    assert.equal((await view()).utilization.find(p=>p.id===people.maya).legacyRecordedMinutes,45)
    assert.equal((await view()).utilization.find(p=>p.id===people.maya).productiveMinutes,0,'legacy unclassified time is not guessed productive')
    await h.api('labor.rate',owner,{person:people.maya,amount:'30',overtimeAfterMinutes:480,overtimeMultiplier:150})
    const labor=(await h.api('labor.entry',cookies.maya,{workOrder:repairs[0],category:'wrench',started:`${day}T08:00`,ended:`${day}T08:45`,reason:'Drive repair'})).id
    assert.equal((await view()).utilization.find(p=>p.id===people.maya).productiveMinutes,0,'pending time is excluded')
    await h.api('labor.review',owner,{entry:labor,decision:'approve',reason:'Checked source time'})
    assert.equal((await view()).utilization.find(p=>p.id===people.maya).productiveMinutes,45)
    const travel=(await h.api('labor.entry',cookies.maya,{workOrder:repairs[0],category:'travel',started:`${day}T09:00`,ended:`${day}T09:30`,reason:'Travel to drive'})).id
    await h.api('labor.review',owner,{entry:travel,decision:'approve',reason:'Checked travel'})
    assert.equal((await view()).utilization.find(p=>p.id===people.maya).productiveMinutes,45,'approved travel is not productive wrench time')
    await window(people.luis,'2026-10-19')
    const old=await work('Overdue booked repair',people.luis,{due:'2026-10-18'})
    await change('planning.slot',slot(old,'2026-10-19','08:00','09:00'))
    if(process.env.PLANNING_SCREENSHOTS) await browserProof(f,'calendar',repairs[0])
    await weekThroughSettings(f)
  } finally {await h.close()}
}

// A planner opens Resource settings from a chosen week, records an absence, removes it and returns to that week.
async function weekThroughSettings({h,owner,people}) {
  const browser=await chromium.launch({headless:true,executablePath:process.env.PLANNING_CHROMIUM||undefined,args:['--no-sandbox','--use-mock-keychain','--password-store=basic']})
  try {
    const context=await browser.newContext({ignoreHTTPSErrors:true})
    await context.addCookies(owner.split('; ').map(pair=>{const at=pair.indexOf('=');return {name:pair.slice(0,at),value:pair.slice(at+1),url:h.origin}}))
    const page=await context.newPage()
    const at=()=>{const url=new URL(page.url());return [url.pathname,url.searchParams.get('from'),url.searchParams.get('view'),url.searchParams.get('error')]}
    const link=name=>page.getByRole('main').getByRole('link',{name,exact:true})
    const windows=page.getByRole('table',{name:'Planning windows',exact:true}).locator('tbody tr')
    const visit=async({width,week,date,choose})=>{
      const reason=`Leave from ${date}`, settings=['/app/settings/resources',week,'week',null], calendar=['/app/planning',week,'week',null]
      const recorded=async()=>(await h.api(`planning?from=${week}&view=week`,owner)).windows.filter(w=>w.reason===reason).map(w=>[w.member_id,w.starts,w.ends])
      const save=async form=>{await Promise.all([page.waitForEvent('domcontentloaded'),form.getByRole('button').click()]);assert.deepEqual(at(),settings)}
      await page.setViewportSize({width,height:1000})
      await page.goto(h.origin+'/app/planning')
      if(choose) {
        await page.getByLabel('Starting day',{exact:true}).fill(week)
        await page.getByLabel('Calendar view',{exact:true}).selectOption('week')
        await page.getByRole('button',{name:'Show calendar',exact:true}).click()
        assert.deepEqual(at(),calendar)
      }
      assert.equal(await page.locator('[data-day]').first().getAttribute('data-day'),week)
      await link('Resource settings').click()
      assert.deepEqual(at(),settings)
      const form=page.locator('form[action="/app/do/planning.window"]')
      await form.getByLabel('Person',{exact:true}).selectOption(people.maya)
      await form.getByLabel('Window',{exact:true}).selectOption('absent')
      await form.getByLabel('Starts',{exact:true}).fill(`${date}T10:00`)
      await form.getByLabel('Ends',{exact:true}).fill(`${date}T12:00`)
      await form.getByLabel('Reason',{exact:true}).fill(reason)
      await save(form)
      const row=windows.filter({hasText:reason})
      assert.equal(await row.count(),1)
      assert.deepEqual(await recorded(),[[people.maya,`${date}T10:00`,`${date}T12:00`]])
      await row.getByLabel('Removal reason',{exact:true}).fill('Leave withdrawn')
      await save(row.locator('form'))
      assert.equal(await row.count(),0)
      assert.deepEqual(await recorded(),[])
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
      await link('Work calendar').click()
      assert.deepEqual(at(),calendar)
      assert.equal(await page.locator('[data-day]').first().getAttribute('data-day'),week)
    }
    await visit({width:1440,week:'2026-11-03',date:'2026-11-05',choose:true})
    await visit({width:390,week:'2026-11-10',date:'2026-11-12',choose:true})
    // In Auckland it is already 21 October while UTC, and New York, still have the 20th.
    await h.api('site.configure',owner,{name:'Harbour Works',timezone:'Pacific/Auckland'})
    await visit({width:1440,week:tomorrow,date:'2026-10-22'})
  } finally {await browser.close()}
}

async function browserProof(f,name,move) {
  const {h,owner,view}=f
  const browser=await chromium.launch({headless:true,executablePath:process.env.PLANNING_CHROMIUM||undefined,args:['--no-sandbox','--use-mock-keychain','--password-store=basic']})
  try {
    await mkdir(process.env.PLANNING_SCREENSHOTS,{recursive:true})
    const context=await browser.newContext({ignoreHTTPSErrors:true})
    await context.addCookies(owner.split('; ').map(pair=>{const at=pair.indexOf('=');return {name:pair.slice(0,at),value:pair.slice(at+1),url:h.origin}}))
    const page=await context.newPage()
    const errors=[];page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
    for(const width of [1440,390]) {
      await page.setViewportSize({width,height:1000})
      const path=name==='resources'?`/app/settings/resources?from=${day}`:`/app/planning?from=${day}`
      assert.equal((await page.goto(h.origin+path)).status(),200)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`${name} fits ${width}`)
      if(name==='calendar') {
        await page.getByRole('table',{name:'Unscheduled work',exact:true}).getByRole('link',{name:/Overdue booked repair/}).waitFor()
        await page.getByLabel('Calendar view',{exact:true}).selectOption('day')
        await page.getByRole('button',{name:'Show calendar',exact:true}).click()
        assert.equal(await page.locator('[data-day]').count(),1)
        await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/calendar-day-${width}.png`,fullPage:true})
        await page.getByLabel('Calendar view',{exact:true}).selectOption('week')
        await page.getByRole('button',{name:'Show calendar',exact:true}).click()
        assert.equal(await page.locator('[data-day]').count(),7)
      }
      // Every button has text; shared shell links also have text labels.
      for(const button of await page.locator('button:visible').all())assert.ok((await button.textContent()).trim(),JSON.stringify(await button.evaluate(b=>({label:b.getAttribute('aria-label'),title:b.getAttribute('title'),html:b.outerHTML}))))
      await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/${name}-${width}.png`,fullPage:true})
      if(name==='resources') {
        if(width===1440) {
          assert.equal(await page.getByRole('table',{name:'Retired resources',exact:true}).getByRole('row').count(),3)
          const qualificationText=await page.getByRole('table',{name:'Qualifications',exact:true}).textContent()
          assert.ok(qualificationText.includes('Dec 31, 2026')&&qualificationText.includes('In date (calculated)'))
          assert.ok(qualificationText.includes('Owner-entered reference — not verified by Gasket with the issuing body.'))
        }
        const leadContext=await browser.newContext({ignoreHTTPSErrors:true})
        await leadContext.addCookies(f.cookies.lead.split('; ').map(pair=>{const at=pair.indexOf('=');return {name:pair.slice(0,at),value:pair.slice(at+1),url:h.origin}}))
        const leadPage=await leadContext.newPage()
        await leadPage.setViewportSize({width,height:1000})
        await leadPage.goto(`${h.origin}/app/settings/resources?from=${day}`)
        assert.equal(await leadPage.getByRole('button',{name:'Retire record',exact:true}).count(),0)
        assert.equal(await leadPage.getByRole('table',{name:'Retired resources',exact:true}).count(),0)
        assert.ok((await leadPage.getByRole('table',{name:'Qualifications',exact:true}).textContent()).includes('Reference held by the owner'))
        await leadPage.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/permitted-planning-${width}.png`,fullPage:true})
        await leadContext.close()
        const data=await view(),repair=data.work.find(w=>w.title==='High voltage repair'),tool=data.tools.find(t=>t.name==='Insulation tester')
        await page.goto(`${h.origin}/app/planning?from=${day}&workOrder=${repair.id}&starts=${day}T13:00&ends=${day}T14:00&tool=${tool.id}`)
        await page.getByRole('heading',{name:'Slot is schedulable'}).waitFor()
        const acceptedUrl=page.url()
        await page.goto(acceptedUrl.replace('T13:00','T11:00').replace('T14:00','T12:00'))
        await page.getByRole('heading',{name:'Resolve constraints'}).waitFor()
        assert.ok((await page.locator('#slot-preview').textContent()).includes('person absent'))
        assert.equal(await page.getByRole('button',{name:'Confirm slot',exact:true}).count(),0)
        await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/refused-slot-${width}.png`,fullPage:true})
        await page.goto(acceptedUrl)
        await page.goto(h.origin+'/app/notices')
        if(width===1440)assert.ok((await page.getByRole('table',{name:'Notices',exact:true}).textContent()).includes('Switchgear training for Luis Ortega expires on 2026-12-01'))
        await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/renewal-notices-${width}.png`,fullPage:true})
        await page.goto(acceptedUrl)
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
        await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/qualified-slot-${width}.png`,fullPage:true})
        await page.goto(h.origin+'/app/automation')
        if(width===1440)assert.equal(await page.locator('dt').filter({hasText:/^In-app notices saved$/}).locator('xpath=following-sibling::dd[1]').textContent(),String((await h.api('automation',owner)).delivery.inApp.stored))
        await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/automation-notices-${width}.png`,fullPage:true})
        await page.goto(`${h.origin}/app/settings/resources?from=${day}`)
        const qualificationForm=page.locator('form[action="/app/do/planning.qualification"]')
        const browserName=`Browser renewal training ${width}`
        const enterQualification=async lead=>{
          await qualificationForm.getByLabel('Person',{exact:true}).selectOption(f.people.luis)
          await qualificationForm.getByLabel('Qualification',{exact:true}).fill(browserName)
          await qualificationForm.getByLabel('Valid through',{exact:true}).fill('2026-12-01')
          await qualificationForm.getByLabel('Evidence reference',{exact:true}).fill('synthetic-gasket-browser')
          await qualificationForm.getByLabel('Remind the owner in Notices',{exact:true}).check()
          await qualificationForm.getByLabel('Days before expiry',{exact:true}).fill(String(lead))
          await qualificationForm.getByRole('button',{name:'Record qualification',exact:true}).click()
          await page.getByRole('table',{name:'Qualifications',exact:true}).getByRole('row').filter({hasText:browserName}).getByText(`Owner reminder ${lead} days before expiry and after expiry`,{exact:true}).waitFor()
        }
        await enterQualification(2)
        const browserIdentity=(await view()).qualifications.find(q=>q.name===browserName).record_id
        await enterQualification(7)
        if(width===1440)assert.equal((await view()).qualifications.find(q=>q.name===browserName).record_id,browserIdentity,'browser reminder preference preserves identity')
        const browserRow=page.getByRole('table',{name:'Qualifications',exact:true}).getByRole('row').filter({hasText:browserName})
        await browserRow.getByLabel('Retirement reason',{exact:true}).fill('Withdraw browser reference')
        await browserRow.getByRole('button',{name:'Retire record',exact:true}).click()
        await page.getByRole('table',{name:'Retired resources',exact:true}).getByRole('row').filter({hasText:browserName}).waitFor()
        if(width===1440)assert.ok(!(await view()).qualifications.some(q=>q.name===browserName),'browser retirement removes eligibility')
        const browserTool=`Browser gauge ${width}`
        const toolForm=page.locator('form[action="/app/do/planning.tool"]').filter({has:page.getByRole('button',{name:'Register tool',exact:true})})
        await toolForm.getByLabel('Tool name',{exact:true}).fill(browserTool)
        await toolForm.getByLabel('Serial or asset number',{exact:true}).fill(`synthetic-gasket-browser-${width}`)
        await toolForm.getByLabel('Calibration valid through',{exact:true}).fill('2026-12-01')
        await toolForm.getByRole('button',{name:'Register tool',exact:true}).click()
        const toolRow=page.getByRole('table',{name:'Tool register',exact:true}).getByRole('row').filter({hasText:browserTool})
        await toolRow.getByLabel('Retirement reason',{exact:true}).fill('Withdraw browser gauge')
        await toolRow.getByRole('button',{name:'Retire record',exact:true}).click()
        await page.getByRole('table',{name:'Retired resources',exact:true}).getByRole('row').filter({hasText:browserTool}).waitFor()
        if(width===1440)assert.ok(!(await view()).tools.some(t=>t.name===browserTool),'browser tool retirement removes eligibility')
        await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/resource-controls-${width}.png`,fullPage:true})
        const erasedRow=page.getByRole('table',{name:'Retired resources',exact:true}).getByRole('row').filter({hasText:browserName})
        await erasedRow.getByRole('link',{name:'Preview erasure',exact:true}).click()
        await page.getByRole('heading',{name:'Qualification dependency preview',exact:true}).waitFor()
        if(width===1440) assert.ok((await page.locator('main').textContent()).includes('Eligible for owner-confirmed erasure'))
        await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/qualification-erasure-preview-${width}.png`,fullPage:true})
        await page.getByRole('checkbox',{name:'I confirm permanent erasure of this previewed qualification family and its eligible copies.',exact:true}).check()
        await page.getByRole('button',{name:'Erase qualification',exact:true}).click()
        await page.getByText('Already erased',{exact:true}).waitFor()
        if(width===1440) assert.ok(!(await view()).retired.some(r=>r.snapshot.name===browserName))
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
        await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/qualification-erasure-result-${width}.png`,fullPage:true})
      }
      if(move) {
        const target=width===1440?'2026-10-22':'2026-10-23'
        await f.window(f.people.maya,target)
        await page.reload()
        if(width===1440) {
          await page.setViewportSize({width,height:2400})
          await page.locator(`[data-work="${move}"]`).dragTo(page.locator(`[data-day="${target}"]`),{sourcePosition:{x:30,y:15}})
        } else {
          await page.getByLabel('Work order',{exact:true}).selectOption(move)
          await page.getByLabel('Starts',{exact:true}).fill(`${target}T08:00`)
          await page.getByLabel('Ends',{exact:true}).fill(`${target}T10:00`)
          await page.getByRole('button',{name:'Preview slot',exact:true}).click()
        }
        await page.getByRole('heading',{name:'Slot is schedulable'}).waitFor({timeout:10000}).catch(async error=>{await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/preview-failure-${width}.png`,fullPage:true});throw new Error(`${error.message}; url=${page.url()}; browser=${errors.join('; ')}; preview=${await page.locator('#slot-preview').count()?await page.locator('#slot-preview').textContent():'(missing)'}`)})
        const before=(await view()).work.find(w=>w.id===move)
        assert.notEqual(before.starts.slice(0,10),target,'preview does not write')
        await page.getByRole('button',{name:'Confirm slot',exact:true}).click()
        assert.equal((await view()).work.find(w=>w.id===move).starts,`${target}T08:00`)
        assert.equal((await view()).work.find(w=>w.id===move).due_date,'2026-10-19')
        await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/moved-${width}.png`,fullPage:true})
      }
    }
    await context.close()
  } finally {await browser.close()}
}
async function stewardBrowserProof(f) {
  const {h,owner,people,cookies,view}=f
  const browser=await chromium.launch({headless:true,executablePath:process.env.PLANNING_CHROMIUM||undefined,args:['--no-sandbox','--use-mock-keychain','--password-store=basic']})
  try {
    for(const width of [1440,390]) {
      const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width,height:1000}})
      const cookie=async value=>context.addCookies(value.split('; ').map(pair=>{const at=pair.indexOf('=');return {name:pair.slice(0,at),value:pair.slice(at+1),url:h.origin}}))
      await cookie(owner)
      const page=await context.newPage(),recordName=`Browser steward ${width}`
      await page.goto(h.origin+'/app/settings/resources')
      const grantForm=page.locator('form[action="/app/do/planning.grant"]').filter({has:page.getByRole('button',{name:'Grant stewardship',exact:true})})
      await grantForm.getByLabel('Steward',{exact:true}).selectOption(people.luis)
      await grantForm.getByLabel('Record kind',{exact:true}).selectOption('qualification')
      await grantForm.getByLabel('Person for qualification',{exact:true}).selectOption(people.maya)
      await grantForm.getByLabel('Record name',{exact:true}).fill(recordName)
      await grantForm.getByLabel('Reason',{exact:true}).fill('Maintain this entered training reference')
      await grantForm.getByLabel('I authorize this exact record scope',{exact:true}).check()
      await grantForm.getByRole('button',{name:'Grant stewardship',exact:true}).click()
      const grantRow=page.getByRole('table',{name:'Resource stewardship',exact:true}).getByRole('row').filter({hasText:recordName})
      await grantRow.getByText('Active',{exact:true}).waitFor()
      await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/steward-grant-${width}.png`,fullPage:true})
      await context.clearCookies();await cookie(cookies.luis)
      await page.goto(h.origin+'/app')
      if(width===390) await page.locator('label[for="gk-menu"]').click()
      await page.getByRole('link',{name:'Resource settings',exact:true}).click()
      const qualificationForm=page.locator('form[action="/app/do/planning.qualification"]').filter({has:page.locator(`input[name="name"][value="${recordName}"]`)})
      await qualificationForm.getByLabel('Valid through',{exact:true}).fill('2027-01-31')
      await qualificationForm.getByLabel('Evidence reference',{exact:true}).fill('synthetic-gasket-browser-steward')
      await qualificationForm.getByRole('button',{name:'Save qualification',exact:true}).click()
      const row=page.getByRole('table',{name:'Qualifications',exact:true}).getByRole('row').filter({hasText:recordName})
      await row.waitFor()
      if(width===1440) {
        assert.ok((await row.textContent()).includes('Jan 31, 2027'))
        assert.ok(!(await page.locator('main').textContent()).includes('synthetic-gasket-browser-steward'))
        assert.equal(await page.getByRole('heading',{name:'Availability and absence',exact:true}).count(),0)
        assert.equal(await page.getByRole('heading',{name:'Resource stewards',exact:true}).count(),0)
      }
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
      await page.screenshot({path:`${process.env.PLANNING_SCREENSHOTS}/steward-records-${width}.png`,fullPage:true})
      await row.getByLabel('Retirement reason',{exact:true}).fill('Withdraw entered training reference')
      await row.getByRole('button',{name:'Retire record',exact:true}).click()
      await row.waitFor({state:'detached'})
      if(width===1440) assert.equal((await view()).retired.find(r=>r.snapshot.name===recordName).retired_by,people.luis)
      await context.clearCookies();await cookie(owner)
      await page.goto(h.origin+'/app/settings/resources')
      await grantRow.getByLabel('Revocation reason',{exact:true}).fill('Stewardship completed')
      await grantRow.getByRole('button',{name:'Revoke stewardship',exact:true}).click()
      await grantRow.getByText('Revoked',{exact:true}).waitFor()
      await h.api('planning.qualification',cookies.luis,{member:people.maya,name:recordName,expires:'2027-01-31',reference:'synthetic-gasket-denied'},403)
      await context.close()
    }
  } finally {await browser.close()}
}

if(process.argv[1]&&import.meta.url===new URL(`file://${process.argv[1]}`).href){await shutdownPlanningJourney();await qualificationPlanningJourney();await calendarPlanningJourney();console.log('Planning journeys passed')}
