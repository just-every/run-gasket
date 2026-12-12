import { initializeBeforeUpgrade, verifyUpgrade, verifyRestoredOwner } from './recovery-upgrade.mjs'
import { restoredOwnerOpen } from './owner-open/restored.mjs'
import { joinedMaintainer, restoredAccess, mailOffAccess } from './restored-access.mjs'
import { printPackFixture, paperPayload } from './print-packs.mjs'
import { erasureFixture, eraseFixture } from './record-erasure.mjs'
import { fileURLToPath } from 'node:url'
// Portable inactive recovery through supported commands and authenticated HTTP.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, writeFile, copyFile, chmod } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { harness, file } from './harness.mjs'
import { addDays } from '../../src/gasket/dates.ts'
import { png } from './fixtures.mjs'
import { installation } from './installation.mjs'

export async function recoveryJourney() {
  const original = await installation(), target = await installation(), corruptTarget = await installation()
  let h
  try {
    const identity = await initializeBeforeUpgrade(original)
    const { owner, vars } = identity
    h = await harness({ vars, installation: original })
    const expiry = await verifyUpgrade(h, identity)
    assert.deepEqual(await h.api('recovery', owner), { backup: null, restore: null, drill: null, backupAgeMinutes: null })
    assert.equal((await h.raw('/api/gasket/recovery')).status, 401)
    await h.api('access.give', owner, { name: 'Recovery lead', email: 'synthetic-gasket-recovery@example.test', role: 'lead' })
    const lead = await h.signIn('synthetic-gasket-recovery@example.test')
    await h.api('recovery', lead, undefined, 403)
    await h.api('recovery.drill', lead, { receipt: 'synthetic-gasket-1', confirm: true }, 403)
    const maintainer = await joinedMaintainer(h, owner)
    const asset = (await h.api('asset.create', owner, { tag: 'synthetic-gasket-recovery', name: 'Recovery pump', serial: 'R-150', model: 'P-150', location: 'Plant' })).id
    await h.submit('asset.update', lead, { asset, revision: 1, tag: 'synthetic-gasket-recovery', name: 'Recovery pump', serial: 'R-150', model: 'P-175', location: 'Plant' }, `/app/assets/${asset}`)
    const bearing = (await h.api('part.create', lead, { number: 'synthetic-gasket-bearing', name: 'Recovery bearing', unit: 'each' })).id
    const alternate = (await h.api('part.create', lead, { number: 'synthetic-gasket-alternate', name: 'Recovery substitute', unit: 'each' })).id
    await h.api('part.receive', lead, { part: alternate, quantity: '3' })
    const applicability = { asset, part: [bearing], quantity: ['1'], serialFrom: ['R-100'], serialTo: ['R-199'], modelFrom: ['P-100'], modelTo: ['P-199'], alternateFor: [bearing], alternate: [alternate], alternateFrom: ['R-100'], alternateTo: ['R-199'], alternateModelFrom: ['P-100'], alternateModelTo: ['P-199'], tool: ['Bearing puller'] }
    await h.api('bom.revise', lead, { ...applicability, note: 'Original model approval' })
    await h.api('bom.revise', lead, { ...applicability, revision: 1, quantity: ['2'], note: 'Two bearings per repair' })
    const modelFacts = async (client, signed) => {
      const row = await client.api(`assets/${asset}`, signed)
      return { model: row.model, serial: row.serial, versions: row.versions, bom: row.bom }
    }
    const checklist = (await h.api('checklist.create', owner, { name: 'Recovery inspection', items: ['Listen for noise'] })).id
    const today = (await h.api('me', owner)).today
    const member=(await h.api('me',owner)).id
    const emailWork = title => h.api('workorder.create', owner, { asset, title, due: today, assignee: member })
    const mailed = (await emailWork('Email accepted before backup')).id
    await h.scheduled('*/15 * * * *')
    assert.equal((await h.api('work-email', owner)).deliveries.find(row => row.work === mailed).state, 'accepted')
    await h.api('workemail.preference', owner, { assigned: true, returned: true, quietStart: '00:00', quietEnd: '23:59' })
    const deferred = (await emailWork('Email held before backup')).id
    await h.scheduled('*/15 * * * *')
    const sourceEmail = await h.api('work-email', owner)
    assert.equal(sourceEmail.deliveries.find(row => row.work === deferred).state, 'deferred')
    const qualification={member,name:'Recovery training',expires:today,reference:'synthetic-gasket-retired-reference',remind:true,remindDays:1}
    await h.api('planning.qualification',owner,qualification)
    const expiryGrant=(await h.api('automation',owner)).rules.find(r=>r.id==='expiry')
    const expiryJob=await h.api('automation.catchup',owner,{rule:'expiry',revision:expiryGrant.revision})
    const reminderEvidence=(await h.api(`/automation/jobs?job=${expiryJob.job}`,owner)).input.qualificationReminders
    assert.equal(reminderEvidence.qualifications[0].expires_on,today)
    assert.equal(reminderEvidence.qualifications[0].remind_days,1)
    assert.equal(reminderEvidence.qualifications[0].consent,1)
    assert.equal(expiryJob.output.notices.filter(n=>n.kind==='qualification_expiry').length,1)
    await h.api('planning.retire',owner,{kind:'qualification',member,name:qualification.name,reason:'Reference withdrawn before backup',revision:(await h.api('planning',owner)).revision})
    const resourceTool=(await h.api('planning.tool',owner,{name:'Recovery gauge',identifier:'synthetic-gasket-retired-tool',calibrationDue:'2099-12-31',revision:(await h.api('planning',owner)).revision})).id
    await h.api('planning.retire',owner,{kind:'tool',id:resourceTool,reason:'Gauge withdrawn before backup',revision:(await h.api('planning',owner)).revision})
    const retiredResources=(await h.api('planning',owner)).retired
    const planning=async (client=h,signed=owner)=>client.api(`planning?from=${today}`,signed)
    const plan=async (action,body)=>h.api(action,owner,{revision:(await planning()).revision,...body})
    const shutdownAsset=(await h.api('asset.create',owner,{tag:'BACKUP-SHUTDOWN',name:'Shutdown pump',location:'Plant'})).id
    const shutdownWork=async title=>(await h.api('workorder.create',owner,{asset:shutdownAsset,title,due:today,assignee:member})).id
    const prerequisite=await shutdownWork('Isolate pump before repair')
    const repair=await shutdownWork('Repair during pump shutdown')
    const later=addDays(today,1)
    const shutdown=(await plan('planning.shutdown.publish',{label:'Recovery shutdown',starts:`${today}T08:00`,ends:`${today}T12:00`})).id
    const tool=(await plan('planning.tool',{name:'Recovery puller',identifier:'SHUTDOWN-RECOVERY-TOOL',calibrationDue:later})).id
    for (const date of [today,later]) {
      await plan('planning.window',{member,starts:`${date}T08:00`,ends:`${date}T16:00`,kind:'available',reason:'Recovery shift'})
    }
    await plan('planning.dependency',{workOrder:repair,predecessor:prerequisite})
    const approverEmail='synthetic-gasket-recovery-supervisor@example.test'
    await h.api('access.give',owner,{name:'Recovery supervisor',email:approverEmail,role:'supervisor'})
    const approver=await h.signIn(approverEmail)
    const submitted=(await h.api('workorder.submit',owner,{workOrder:prerequisite,version:1})).version
    await h.api('workorder.review',approver,{workOrder:prerequisite,version:submitted,decision:'approve'})
    await plan('planning.slot',{workOrder:repair,starts:`${today}T09:00`,ends:`${today}T10:00`,shutdown,tool:[tool]})
    const move=(await plan('planning.shutdown.move',{shutdown,starts:`${later}T08:00`,ends:`${later}T12:30`,reason:'Recovery reschedule'})).move
    await plan('planning.slot',{workOrder:repair,starts:`${later}T09:00`,ends:`${later}T10:00`,tool:[tool]})
    const shutdownFacts=async (client,signed)=>{
      const view=await planning(client,signed)
      const work=view.work.find(w=>w.id===repair)
      return { window:view.shutdowns.find(w=>w.id===shutdown), moves:view.shutdownMoves.filter(m=>m.shutdown_id===shutdown),
        slot:[work.starts,work.ends,work.shutdown_id,work.toolIds], dependencies:work.dependencies,
        notices:(await client.api('notices',signed)).filter(n=>n.kind==='shutdown_moved') }
    }
    const retainedShutdown=await shutdownFacts(h,owner)
    assert.equal(retainedShutdown.moves[0].bookings[0].starts,`${today}T09:00`)
    assert.equal(retainedShutdown.dependencies[0].ready,true)
    assert.equal(retainedShutdown.notices.length,1)
    const recoveryLead=(await h.api('members',owner)).find(m=>m.role==='lead').id
    const dashboard = { name: 'Recovered maintenance dashboard', from: '2026-06-11', to: '2026-06-12' }
    const { id: dashboardId } = await h.api('dashboard.save', lead, dashboard)
    const dashboardPath = `/app/dashboards/${dashboardId}`
    const direct=(await h.api('conversation.start',owner,{member:recoveryLead})).id
    const directSubmission={conversation:direct,submissionKey:randomUUID(),body:'synthetic-gasket-recovery-message'}
    const directMessage=(await h.api('message.send',owner,directSubmission)).message
    await h.api('conversation.read',lead,{conversation:direct,through:directMessage.seq})
    await h.api('message.send',lead,{conversation:direct,submissionKey:randomUUID(),body:'synthetic-gasket-recovery-reply'})
    const directOwner=await h.api(`conversations/${direct}`,owner)
    const directLead=await h.api(`conversations/${direct}`,lead)
    assert.equal(directOwner.unread,1)
    assert.equal(directLead.unread,0)
    const stewardship=(await h.api('planning.grant',owner,{grantee:recoveryLead,site:'primary',kind:'tool',target:'',name:'Recovery gauge',revision:0,enabled:true,consent:true,reason:'Maintain the recovery gauge'})).id
    await h.api('schedule.create', owner, { asset, checklist, title: 'Recovery PM', everyDays: 30, firstDue: today })
    const credential = await h.api('service.create', owner, { name: 'Synthetic recovery service', scopes: ['assets:read'], expiresAt: Date.now() + 30 * 86400_000, consent: true })
    const bearerHash = createHash('sha256').update(credential.token).digest('hex')
    const serviceUse = () => h.raw('/api/gasket/v1/assets', { headers: { authorization: `Bearer ${credential.token}` } })
    assert.equal((await serviceUse()).status, 200)
    const subscription = await h.api('webhook.subscribe', owner, { name: 'Recovery receiver', endpoint: 'https://receiver.example.test/recovery', events: ['work.changed'] })
    await h.api('webhook.control', owner, { subscription: subscription.id, revision: 1, paused: false, reason: 'Receiver confirmed' })
    const accepted = await h.api('workorder.create', owner, { asset, title: 'Accepted before backup', due: today, assignee: (await h.api('me', owner)).id })
    assert.equal((await h.api('work-email', owner)).deliveries.find(row => row.work === accepted.id).state, 'queued')
    await h.api('workorder.reserve', lead, { workOrder: accepted.id, part: alternate, insteadOf: bearing, quantity: '2' })
    const retainedModels = await modelFacts(h, owner)
    assert.deepEqual([retainedModels.model, retainedModels.versions[0].value.model], ['P-175', 'P-150'])
    assert.deepEqual(retainedModels.bom.revisions.map(row => [row.number, row.createdBy, row.lines[0].model_from, row.alternates[0].model_to]), [[2, 'Recovery lead', 'P-100', 'P-199'], [1, 'Recovery lead', 'P-100', 'P-199']])
    const workPhoto = (await h.api('workorder.evidence', owner, { workOrder: accepted.id, version: 1, file: file('synthetic-gasket-private-photo.png', png, 'image/png') })).evidence
    const retainedReservations = (await h.api(`work/${accepted.id}`, owner)).reservations
    const portal = (await h.api('request.portal', owner, { name: 'Recovery intake', fields: [] })).id
    const intakeTarget = (await h.api('request.target', owner, { portal, kind: 'asset', asset, name: 'Recovery pump', publishConsent: true })).id
    assert.equal((await h.raw(`/request/${portal}`, { cookie: owner, body: { target: intakeTarget, submissionKey: randomUUID(), description: 'synthetic-gasket-private-fault', urgency: 'normal', contact: 'synthetic-gasket-private-contact', photo: file('request.png', png, 'image/png') } })).status, 303)
    const request = (await h.api('search?kind=request&q=synthetic-gasket-private-fault', owner)).rows[0].id
    const photo = (await h.api(`requests/${request}`, owner)).files[0].id
    const mismatched = (await h.api('asset.create', owner, { tag: 'synthetic-gasket-mismatch', name: 'Different recovery model', serial: 'R-150', model: 'P-250', location: 'Plant' })).id
    await h.api('bom.revise', owner, { ...applicability, asset: mismatched })
    const refusedWork = (await h.api('workorder.create', owner, { asset: mismatched, title: 'Restored model refusal', due: today, assignee: member })).id
    const sourceSchedule = await h.api('schedules', owner)
    const sourceRules = (await h.api('automation' + '/jobs', owner)).rules
    const paperWork=await printPackFixture(h,owner,member)
    const paperPack=(await h.api('printpack.issue',owner,{workOrder:paperWork.work,version:1})).id
    const paperPdf=Buffer.from(await (await h.raw(`/app/print-packs/${paperPack}/pack.pdf`,{cookie:owner})).arrayBuffer())
    const paperPreview=(await h.api('printpack.preview',owner,paperPayload(paperWork,paperPack,`${today}T00:00`))).id
    const paperDraft=await h.api(`print-previews/${paperPreview}`,owner)
    const paperAccept={preview:paperPreview,digest:paperDraft.digest,confirm:true}
    const paperReceipt=(await h.api('printpack.accept',owner,paperAccept)).receipt
    const erasedRecords=await erasureFixture(h,owner,asset)
    const paperSnapshot=await h.api(`work/${paperWork.work}`,owner)
    const enrolled=await h.raw('/api/gasket/offline/enroll',{cookie:owner,body:{name:'Source offline browser'}})
    assert.equal(enrolled.status,200)
    const offlineCookies=enrolled.headers.getSetCookie().map(cookie=>cookie.split(';')[0]).join('; ')
    const offlineSession=`${owner.split('; ')[0]}; ${offlineCookies}`
    const offlineWork=await printPackFixture(h,owner,member)
    const offlinePack=await h.api('offline/download',offlineSession,{workOrder:offlineWork.work})
    await h.api('offline/sync',offlineSession,{download:offlinePack.id,outcome:['pass'],value:[''],note:['Accepted offline before export']})
    const offlineSnapshot=await h.api(`work/${offlineWork.work}`,owner)
    assert.equal(offlineSnapshot.items[0].result.note,'Accepted offline before export')
    const offlineEvents = async (worker, cookie) => (await worker.api('audit?action=workorder.results', cookie)).rows
      .filter(row => row.subject === offlineWork.work)
    const offlineAudit = await offlineEvents(h, owner)
    assert.equal(offlineAudit.length, 1)
    assert.equal(JSON.parse(offlineAudit[0].detail).door, 'sync')
    await h.stop()
    const archive = join(h.installation.root, 'exports', 'recovery.rer')
    await h.installation.rer('export', '--output', archive)
    const bytes = await readFile(archive)
    assert.ok(!bytes.includes(Buffer.from(subscription.secret)), 'the one-time signing key is absent')
    assert.ok(!bytes.includes(Buffer.from(credential.token)), 'service bearer secrets are absent from exports')
    const records = bytes.toString().trim().split('\n').map(line => JSON.parse(line))
    assert.ok(!records[0].tables.some(row => row.name === 'agent_door_installer_grants'))
    assert.ok(records[0].tables.some(row => row.name === 'agent_door_access_revocations' && row.count === 1))
    const dashboardRows = archive => archive.flatMap(record => record.items ?? [])
      .filter(item => item.kind === 'row' && item.table === 'gk_maintenance_dashboards').map(item => item.row)
    assert.ok(records[0].tables.some(row => row.name === 'gk_maintenance_dashboards'))
    const savedDashboards = dashboardRows(records)
    assert.equal(savedDashboards.length, 1)
    const [{ created_at, ...savedDashboard }] = savedDashboards
    assert.ok(Number.isSafeInteger(created_at))
    assert.deepEqual(savedDashboard, {
      id: dashboardId, site_id: 'primary', owner_id: recoveryLead, name: dashboard.name, from_day: dashboard.from, to_day: dashboard.to,
    })
    for(const table of ['gk_print_packs','gk_print_previews','gk_print_entries','gk_conversations','gk_messages','gk_message_reads']) assert.ok(records[0].tables.some(row=>row.name===table),'the archive inventories direct messaging records')
    const archivedMessages=records.flatMap(record=>record.items??[]).filter(item=>item.kind==='row'&&item.table==='gk_messages')
    assert.deepEqual(archivedMessages.map(item=>item.row.body).sort(),['synthetic-gasket-recovery-message','synthetic-gasket-recovery-reply'])
    const archiveRows=table=>records.flatMap(record=>record.items??[]).filter(item=>item.kind==='row'&&item.table===table).map(item=>item.row)
    assert.deepEqual(archiveRows('gk_work_shutdowns'),[{work_order_id:repair,shutdown_id:shutdown}])
    assert.equal(archiveRows('gk_shutdown_windows')[0].published_by,member)
    assert.equal(archiveRows('gk_shutdown_moves')[0].id,move)
    assert.deepEqual(JSON.parse(archiveRows('gk_shutdown_slot_history')[0].tools),[tool])
    assert.deepEqual(archiveRows('gk_planning_dependencies').map(d=>[d.work_order_id,d.predecessor_id]),[[repair,prerequisite]])
    assert.equal(archiveRows('gk_planning_slots').find(s=>s.work_order_id===repair).shutdown_id,shutdown)
    assert.ok(!bytes.includes(Buffer.from(bearerHash)), 'archives exclude the usable bearer verifier as well as its token')
    const credentials = records.flatMap(record => record.items ?? []).filter(item => item.kind === 'row' && item.table === 'gk_api_credentials')
    assert.deepEqual(credentials.map(item => [item.row.id, item.row.token_hash, item.row.revoked_at]), [[credential.id, `inactive-${credential.id}`, null]])
    const subscriptions = records.flatMap(record => record.items ?? []).filter(item => item.kind === 'row' && item.table === 'gk_connector_subscriptions')
    assert.equal(subscriptions.length, 1)
    assert.equal(subscriptions[0].row.secret_cipher, '', 'encrypted signing keys are also excluded')
    assert.ok(!records[0].tables.some(table => ['oa_sessions','oa_tokens','oa_credentials'].includes(table.name)))
    assert.ok(!records[0].tables.some(table => ['gk_offline_devices','gk_offline_downloads'].includes(table.name)), 'archives omit browser credentials and their download leases')
    const damaged = join(h.installation.root, 'damaged.rer')
    await writeFile(damaged, bytes.subarray(0, Math.floor(bytes.length / 2)))
    await assert.rejects(corruptTarget.rer('import', '--input', damaged, '--yes'))
    // A clean import succeeds after the rejected corrupt attempt.
    const importResult = await corruptTarget.rer('import', '--input', archive, '--yes')
    assert.match(importResult, /gk_work_email_deliveries imported with state="excluded"/)
    assert.match(importResult, /gk_work_email_deliveries imported with reason="inactive_restore"/)
    const roundTrip = join(corruptTarget.root, 'exports', 'round-trip.rer')
    await corruptTarget.rer('export', '--output', roundTrip)
    const reexport = (await readFile(roundTrip, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const emailRows = (archiveRecords, table) => archiveRecords.flatMap(record => record.items ?? [])
      .filter(item => item.kind === 'row' && item.table === table).map(item => item.row)
      .sort((a, b) => (a.id ?? a.member_id).localeCompare(b.id ?? b.member_id))
    assert.deepEqual(emailRows(reexport, 'gk_work_email_preferences'), emailRows(records, 'gk_work_email_preferences'))
    assert.deepEqual(emailRows(reexport, 'gk_work_email_deliveries'), emailRows(records, 'gk_work_email_deliveries').map(row =>
      ['queued', 'deferred'].includes(row.state) ? { ...row, state: 'excluded', reason: 'inactive_restore' } : row))
    await target.rer('import', '--input', archive, '--yes')
    const restored = await harness({ vars: h.vars, installation: target })
    try {
      assert.equal((await restored.raw('/api/gasket/me', { cookie: owner })).status, 401, 'source sessions are excluded')
      assert.equal((await restored.raw('/api/gasket/v1/assets', { headers: { authorization: `Bearer ${credential.token}` } })).status, 401, 'restore never reactivates a source service credential')
      const signed = await restored.signIn(h.vars.OWNER_EMAIL)
      assert.equal((await restored.raw('/setup', { cookie: signed, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
      await verifyRestoredOwner(restored, signed, identity, expiry)
      assert.deepEqual(await shutdownFacts(restored,signed),retainedShutdown,'inactive restore preserves shutdown bookings, dependencies, move history and notice identity')
      assert.equal((await restored.raw('/api/gasket/offline/device',{cookie:`${signed.split('; ')[0]}; ${offlineCookies}`})).status,403)
      assert.doesNotMatch(await (await restored.raw('/app/settings/devices',{cookie:signed})).text(),/Source offline browser/)
      assert.deepEqual(await restored.api(`work/${offlineWork.work}`,signed),offlineSnapshot,'accepted offline edits survive archive restore')
      assert.deepEqual(await offlineEvents(restored, signed), offlineAudit, 'restored audit preserves the accepted offline upload and its attribution')
      assert.deepEqual(Buffer.from(await (await restored.raw(`/app/request-files/${photo}`, { cookie: signed })).arrayBuffer()), png, 'restored original attachment bytes reconcile')
      assert.equal((await restored.api('service-credentials', signed)).find(row => row.id === credential.id).revoked_at, 0)
      assert.deepEqual(await modelFacts(restored, signed), retainedModels, 'inactive restore preserves model identity history and both BOM restriction revisions with attribution')
      assert.deepEqual((await restored.api(`work/${accepted.id}`, signed)).reservations, retainedReservations, 'inactive restore preserves approved substitute commitments')
      const beforeRefusal = { parts: await restored.api('parts', signed), work: await restored.api(`work/${refusedWork}`, signed) }
      assert.equal((await restored.api('workorder.reserve', signed, { workOrder: refusedWork, part: alternate, insteadOf: bearing, quantity: '1' }, 409)).error, 'substitute_not_compatible')
      assert.deepEqual({ parts: await restored.api('parts', signed), work: await restored.api(`work/${refusedWork}`, signed) }, beforeRefusal)
      console.log('PROBE ASSET-006 inactive restore: rer export and import then authenticated JSON -> model history, BOM restrictions and substitute reservations reconcile; mismatched reservation remains refused without effects')

      assert.equal((await restored.raw(`/app/print-packs/${paperPack}/pack.pdf`,{cookie:owner})).status,303,'source sessions cannot open restored packs')
      assert.deepEqual(Buffer.from(await (await restored.raw(`/app/print-packs/${paperPack}/pack.pdf`,{cookie:signed})).arrayBuffer()),paperPdf,'immutable pack bytes reconcile after inactive restore')
      assert.deepEqual(Buffer.from(await (await restored.raw(`/app/print-previews/${paperPreview}/original`,{cookie:signed})).arrayBuffer()),png,'the original paper bytes and digest reconcile')
      assert.deepEqual((await restored.api('printpack.accept',signed,paperAccept)).receipt,paperReceipt,'durable receipt survives restore and makes a replay inert')
      assert.deepEqual(await restored.api(`work/${paperWork.work}`,signed),paperSnapshot,'restore and replay duplicate no result or original')
      const restoredPlanning=await restored.api('planning',signed)
      const restoredGrant=(await restored.api('resource-records',signed)).grants.find(g=>g.id===stewardship)
      assert.equal(restoredGrant.active,0,'restoring an archive never reactivates stewardship')
      assert.equal(restoredGrant.effective,0)
      const restoredLead=await restored.reinvite((await restored.api('members',signed)).find(m=>m.id===recoveryLead).email,signed)
      assert.equal((await restored.raw(dashboardPath, { cookie: lead })).status, 303, 'source sessions cannot open restored dashboards')
      assert.equal((await restored.raw(dashboardPath, { cookie: signed })).status, 404, 'restore preserves private dashboard ownership')
      const restoredDashboard = await restored.raw(dashboardPath, { cookie: restoredLead })
      assert.equal(restoredDashboard.status, 200)
      const dashboardHtml = await restoredDashboard.text()
      assert.ok(dashboardHtml.includes(`<h1>${dashboard.name}</h1>`))
      assert.ok(dashboardHtml.includes('Jun 11, 2026 to Jun 12, 2026'))
      assert.equal((await restored.raw(`/api/gasket/conversations/${direct}`,{cookie:owner})).status,401,'a source session cannot read restored messages')
      assert.deepEqual(await restored.api(`conversations/${direct}`,signed),directOwner,'restored originals and owner unread state reconcile')
      assert.deepEqual(await restored.api(`conversations/${direct}`,restoredLead),directLead,'each participant keeps their independent read marker')
      const restoredReplay=await restored.api('message.send',signed,directSubmission)
      assert.equal(restoredReplay.replayed,true)
      assert.deepEqual(restoredReplay.message,directMessage,'restoration preserves durable submission identity without a second message')
      assert.equal((await restored.api('audit?action=message.send',signed)).rows.length,2)
      await restored.api('planning.tool',restoredLead,{name:'Recovery gauge',identifier:'synthetic-gasket-restore-denied',calibrationDue:'2099-12-31',revision:restoredPlanning.revision},403)
      assert.deepEqual(restoredPlanning.retired,retiredResources,'retired evidence and attribution reconcile after empty restore')
      assert.deepEqual((await restored.api(`/automation/jobs?job=${expiryJob.job}`,signed)).input.qualificationReminders,reminderEvidence,'qualification reminder inputs survive retirement and inactive empty restore')
      assert.deepEqual(restoredPlanning.qualifications,[],'retired qualification is not restored into eligibility')
      assert.deepEqual(restoredPlanning.tools.map(row=>row.id),[tool],'only the active tool is restored into eligibility')
      assert.equal((await restored.api('audit?action=planning.retire',signed)).rows.length,2)
      await restored.api('planning.tool',signed,{id:resourceTool,name:'Recovery gauge',identifier:'synthetic-gasket-retired-tool',calibrationDue:'2099-12-31',revision:restoredPlanning.revision},404)
      const recovery = await restored.api('recovery', signed)
      assert.equal(recovery.restore.kind, 'restore')
      assert.equal(recovery.restore.recovery_point, records[0].exportedAt)
      assert.equal(recovery.restore.content_hash, records.at(-1).contentHash)
      assert.equal(recovery.restore.archive_hash, records.at(-1).archiveHash)
      assert.equal(recovery.drill, null, 'an import does not claim a verified drill')
      await restored.api('recovery.drill', signed, { receipt: recovery.restore.id }, 400)
      await restored.submit('recovery.drill', signed, { receipt: recovery.restore.id, confirm: 'yes' }, '/app/automation')
      const drill = (await restored.api('recovery', signed)).drill
      assert.equal(drill.drill_by, (await restored.api('me', signed)).id)
      assert.ok(drill.drill_at)
      await restored.api('recovery.drill', signed, { receipt: recovery.restore.id, confirm: true })
      assert.equal((await restored.api('audit?action=recovery.drill', signed)).rows.length, 1, 'drill confirmation is idempotent')
      const replacement = await restored.api('service.create', signed, { name: 'Synthetic restored replacement', scopes: ['assets:read'], expiresAt: Date.now() + 30 * 86400_000, consent: true })
      assert.notEqual(replacement.id, credential.id)
      const replacementUse = await restored.raw('/api/gasket/v1/assets', { headers: { authorization: `Bearer ${replacement.token}` } })
      assert.equal(replacementUse.status, 200, 'deliberate replacement issuance restores only fresh authority')
      assert.ok((await replacementUse.json()).rows.some(row => row.id === asset))
      assert.equal((await restored.raw('/api/gasket/v1/assets', { headers: { authorization: `Bearer ${credential.token}` } })).status, 401)
      await restored.api('service.revoke', signed, { credential: replacement.id })
      assert.equal((await restored.raw('/api/gasket/v1/assets', { headers: { authorization: `Bearer ${replacement.token}` } })).status, 401)
      assert.ok((await restored.api('service-credentials', signed)).find(row => row.id === replacement.id).revoked_at !== null)

      const schedules = await restored.api('schedules', signed)
      assert.ok(schedules.length); assert.ok(schedules.every(row => !row.active))
      assert.ok((await restored.api('automation' + '/jobs', signed)).rules.every(row => row.paused))
      const connector = (await restored.api('connectors', signed)).subscriptions.find(row => row.id === subscription.id)
      assert.equal(connector.paused, true)
      const before = await restored.api('work?state=open', signed)
      assert.ok(before.some(row => row.id === accepted.id))
      const restoredEmail = await restored.api('work-email', signed)
      assert.deepEqual(restoredEmail.preferences, sourceEmail.preferences)
      assert.deepEqual(restoredEmail.deliveries.find(row => row.work === mailed), sourceEmail.deliveries.find(row => row.work === mailed))
      for (const id of [accepted.id, deferred]) {
        const delivery = restoredEmail.deliveries.find(row => row.work === id)
        assert.deepEqual([delivery.state, delivery.reason], ['excluded', 'inactive_restore'])
      }
      const mailCount = restored.mails.length
      await restored.scheduled('*/15 * * * *')
      assert.deepEqual(await restored.api('work?state=open', signed), before, 'restored PMs create no work')
      assert.equal(restored.mails.length, mailCount, 'restored jobs send no mail')
      if (process.env.GASKET_RECOVERY_SCREENSHOTS) {
        const { chromium } = await import('@playwright/test')
        const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] })
        try {
          for (const width of [1440,390]) {
            const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height: 1000 } })
            await context.addCookies(signed.split('; ').map(pair => { const at=pair.indexOf('='); return { name:pair.slice(0,at),value:pair.slice(at+1),url:restored.origin } }))
            const page = await context.newPage()
            for (const [name,path] of [['automation','/app/automation'],['schedules','/app/schedules']]) {
              await page.goto(restored.origin + path)
              await page.getByRole('heading', { name: name === 'automation' ? 'Automation' : 'Schedules', exact: true, level: 1 }).waitFor()
              if (name === 'automation') {
                await page.getByRole('heading', { name: 'Backup and recovery', exact: true }).waitFor()
                assert.match(await page.locator('main').innerText(), /Last owner-confirmed restore drill/)
              }
              await page.evaluate(async () => { await document.fonts.ready })
              assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${name} fits ${width}`)
              await page.screenshot({ path: `${process.env.GASKET_RECOVERY_SCREENSHOTS}/${name}-${width}.png`, fullPage: true })
            }
            await context.close()
          }
        } finally { await browser.close() }
      }
      await restored.stop()
      const roundTrip = join(target.root, 'exports', 'dashboard-round-trip.rer')
      await target.rer('export', '--output', roundTrip)
      const roundTripRecords = (await readFile(roundTrip, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      assert.deepEqual(dashboardRows(roundTripRecords), savedDashboards, 'restore preserves every exported dashboard field')
      await assert.rejects(target.rer('import', '--input', archive, '--yes'), /empty|occupied|not_empty/)
      const unchanged = await harness({ vars: h.vars, installation: target })
      try {
        const stillOwner = await unchanged.signIn(h.vars.OWNER_EMAIL)
        assert.deepEqual((await unchanged.api('printpack.accept',stillOwner,paperAccept)).receipt,paperReceipt,'paper receipt remains durable after restored Worker restart')
        assert.deepEqual(await unchanged.api(`conversations/${direct}`,stillOwner),directOwner,'restored messaging remains durable after another Worker restart')
        assert.deepEqual(await unchanged.api('work?state=open', stillOwner), before, 'nonempty refusal writes no work')
        assert.deepEqual(await unchanged.api('schedules', stillOwner), schedules, 'nonempty refusal changes no PMs')
        await restoredAccess(unchanged, stillOwner, maintainer, asset)
      } finally { await unchanged.close() }
      await restoredOwnerOpen(corruptTarget, {
        email: h.vars.OWNER_EMAIL, operator: identity.operator, site: 'Recovery estate',
        workId: accepted.id, staff: maintainer,
      })
      await mailOffAccess(corruptTarget, h.vars, maintainer)
    } finally { await restored.close() }
    let source = await harness({ vars: h.vars, installation: h.installation })
    try {
      const signed = await source.signIn(h.vars.OWNER_EMAIL)
      assert.deepEqual(await source.api(`conversations/${direct}`,signed),directOwner,'export leaves source messages and read state unchanged')
      assert.equal((await source.raw('/api/gasket/v1/assets', { headers: { authorization: `Bearer ${credential.token}` } })).status, 200, 'export leaves the source credential active')
      const backup = await source.api('recovery', signed)
      assert.equal(backup.backup.kind, 'backup')
      assert.equal(backup.backup.recovery_point, records[0].exportedAt)
      assert.equal(backup.backup.content_hash, records.at(-1).contentHash)
      assert.equal(backup.restore, null)
      assert.equal(backup.drill, null)
      assert.ok(Number.isFinite(backup.backupAgeMinutes))
      if (process.env.GASKET_RECOVERY_SCREENSHOTS) await backupBrowser(source, signed)
      assert.deepEqual(await source.api('schedules', signed), sourceSchedule, 'export leaves source schedules active')
      assert.deepEqual((await source.api('automation' + '/jobs', signed)).rules, sourceRules)
      const retiredQualification=(await source.api('planning',signed)).retired.find(r=>r.kind==='qualification')
      const qualificationPreview=await source.api(`retention-preview?kind=qualification&id=${retiredQualification.id}`,signed)
      assert.equal(qualificationPreview.eligible,true)
      assert.equal(qualificationPreview.dependencies.reminders,1)
      const qualificationErased=await source.api('qualification.erase',signed,{id:retiredQualification.id,revision:qualificationPreview.revision,confirm:true})
      await source.stop()
      const qualificationArchive=join(h.installation.root,'exports','qualification-erased.rer')
      await h.installation.rer('export','--output',qualificationArchive)
      const qualificationBytes=await readFile(qualificationArchive)
      assert.ok(!qualificationBytes.includes(Buffer.from(qualification.reference)),'qualification erasure alone removes reference bytes')
      assert.ok(!qualificationBytes.includes(Buffer.from(qualification.name)),'qualification erasure removes stored reminder text and correction copies')
      const qualificationFence=await installation()
      try {
        await copyFile(qualificationArchive,join(qualificationFence.root,'qualification-journal.rer'))
        await chmod(join(qualificationFence.root,'qualification-journal.rer'),0o600)
        await assert.rejects(qualificationFence.rer('import','--input',archive,'--journal','qualification-journal.rer','--yes'),/erasure_epoch/,'qualification erasure alone fences an older archive')
      } finally {await qualificationFence.remove()}
      source=await harness({vars:h.vars,installation:h.installation})
      const continued=await source.signIn(h.vars.OWNER_EMAIL)
      const retainedBackup=(await source.api('recovery',continued)).backup
      await eraseFixture(source,continued,erasedRecords)
      const current = await source.api(`requests/${request}`, signed)
      await source.api('request.erase', signed, { request, version: current.version, confirm: true })
      const erased = await source.api(`requests/${request}`, signed)
      assert.equal(erased.description, '', 'erasure removes private fault text')
      assert.equal(erased.contact, '', 'erasure removes contact text')
      assert.deepEqual(erased.files, [], 'erasure removes file records')
      assert.equal((await source.raw(`/app/request-files/${photo}`, { cookie: signed })).status, 404, 'erasure removes photo bytes')
      const attachment = await source.api(`retention-preview?kind=attachment&id=${workPhoto}`, signed)
      assert.equal(attachment.eligible, true)
      await source.api('attachment.erase', signed, { evidence: workPhoto, version: attachment.version, confirm: true })
      assert.equal((await source.raw(`/app/evidence/${workPhoto}`, { cookie: signed })).status, 404)
      await source.stop()
      await assert.rejects(h.installation.rer('export', '--output', archive))
      const reopened = await harness({ vars: h.vars, installation: h.installation })
      try {
        const checkOwner = await reopened.signIn(h.vars.OWNER_EMAIL)
        assert.deepEqual((await reopened.api('recovery', checkOwner)).backup, retainedBackup, 'refused export does not advance backup freshness')
      } finally { await reopened.close() }
      const later = join(h.installation.root, 'exports', 'after-erasure.rer')
      await h.installation.rer('export', '--output', later)
      const afterBytes = await readFile(later)
      for (const text of ['synthetic-gasket-erased-person','synthetic-gasket-erased@example.test','synthetic-gasket-erased-work','synthetic-gasket-erased-description','synthetic-gasket-erased-original.png','synthetic-gasket-erased-second.png','synthetic-gasket-erased-comment']) assert.ok(!afterBytes.includes(Buffer.from(text)),`archive removes ${text}`)
      assert.ok(!afterBytes.includes(Buffer.from(qualification.reference)), 'erased qualification references are absent from archive bytes')
      assert.ok(!afterBytes.includes(Buffer.from('synthetic-gasket-private-fault')), 'anonymous archive contains no erased fault')
      assert.ok(!afterBytes.includes(Buffer.from('synthetic-gasket-private-photo.png')), 'work attachment filename is absent from the later archive')
      assert.ok(!afterBytes.includes(Buffer.from('synthetic-gasket-private-contact')), 'anonymous archive contains no erased contact')
      const fenced = await installation()
      try {
        const journal = join(fenced.root, 'later-erasure.rer')
        await copyFile(later, journal)
        await chmod(journal, 0o600)
        await assert.rejects(fenced.rer('import', '--input', archive, '--journal', 'later-erasure.rer', '--yes'), /erasure_epoch/, 'a later erasure journal blocks an older archive before publication')
        await fenced.rer('import', '--input', later, '--yes')
        const clean = await harness({ vars: h.vars, installation: fenced })
        try {
          const cleanOwner = await clean.signIn(h.vars.OWNER_EMAIL)
          assert.equal((await clean.raw('/setup', { cookie: cleanOwner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
          await clean.api(`work/${erasedRecords.work}`,cleanOwner,undefined,404)
          assert.equal((await clean.raw(`/app/evidence/${erasedRecords.photo}`,{cookie:cleanOwner})).status,404)
          const person=(await clean.api('members',cleanOwner)).find(row=>row.id===erasedRecords.person)
          assert.deepEqual([person.name,person.status],['Erased user','ended'])
          assert.equal((await clean.api(`record-erasure-preview?kind=user&id=${erasedRecords.person}`,cleanOwner)).erased,true)
          assert.deepEqual((await clean.api(`retention-preview?kind=qualification&id=${retiredQualification.id}`,cleanOwner)).result,qualificationErased.result,'restored erasure result is durable')
          const planning=await clean.api('planning',cleanOwner)
          assert.deepEqual(planning.qualifications,[],'erased references never regain eligibility')
          assert.deepEqual(planning.retired.map(r=>r.kind),['tool'],'erased personal reference does not return; tool history remains')
          assert.ok(!JSON.stringify((await clean.api('audit',cleanOwner)).rows).includes(qualification.reference),'restored audit remains anonymized')
          const retained = await clean.api(`requests/${request}`, cleanOwner)
          assert.equal((await clean.raw(`/app/evidence/${workPhoto}`, { cookie: cleanOwner })).status, 404, 'erased work attachment never reappears after restore')
          assert.equal((await clean.api(`retention-preview?kind=attachment&id=${workPhoto}`, cleanOwner)).erased, true)
          assert.equal(retained.description, '', 'erased fault never reappears after restore')
          assert.equal(retained.contact, '', 'erased contact never reappears after restore')
          assert.deepEqual(retained.files, [], 'erased photo never reappears after restore')
        } finally { await clean.close() }
      } finally { await fenced.remove() }

    } finally { await source.close() }
    console.log('Inactive recovery: corrupt refusal, clean restore, excluded sessions, preserved work, paused PMs and connectors, and nonempty refusal passed')
  } finally { await h?.close(); await original.remove(); await target.remove(); await corruptTarget.remove() }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await recoveryJourney()


export async function backupBrowser(h, cookie) {
  const { chromium } = await import('@playwright/test')
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] })
  try {
    for (const width of [1440,390]) {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height: 1000 } })
      await context.addCookies(cookie.split('; ').map(pair => { const at=pair.indexOf('='); return { name:pair.slice(0,at),value:pair.slice(at+1),url:h.origin } }))
      const page = await context.newPage()
      await page.goto(h.origin + '/app/automation')
      await page.getByRole('heading', { name: 'Backup and recovery', exact: true }).waitFor()
      const recovery = await h.api('recovery', cookie)
      assert.ok(recovery.backup)
      assert.ok(!(await page.locator('main').innerText()).includes('No completed backup recorded'))
      await page.evaluate(async () => { await document.fonts.ready })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `backup reporting fits ${width}`)
      await page.screenshot({ path: `${process.env.GASKET_RECOVERY_SCREENSHOTS}/backup-${width}.png`, fullPage: true })
      await context.close()
    }
  } finally { await browser.close() }
}
