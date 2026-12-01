import { customStatements } from './custom-fields'
import { requestClock } from './request-response'
import { requestWorkAccess } from './request-sources'
// Opt-in operator intake. Anonymous traffic has no register/list/detail door.
import type { Bindings } from '../auth.server'
import { can, requireCapability, type Actor } from './actor'
import { all, commit, GasketError, guard, insist, newId, now, one, sha256Hex, stmt, type Row } from './core'
import { isDate } from './dates'
import { sanitiseRequestPhoto } from './request-photos'
import { Input } from './input'

export type RequestField = { key: string; label: string; type: 'text'|'choice'|'number'|'date'|'photo'; required: boolean; options?: string[] }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function triager(actor: Actor) { insist(can(actor,'work.assign'), 'forbidden',403) }
function fieldsOf(value: unknown): RequestField[] {
  insist(Array.isArray(value) && value.length <= 20,'invalid_request_fields')
  const keys = new Set<string>()
  return value.map(f => {
    insist(f && typeof f==='object' && /^[a-z][a-z0-9_]{0,39}$/.test(f.key) && !keys.has(f.key),'invalid_field_key')
    keys.add(f.key)
    insist(typeof f.label==='string' && f.label.trim().length>0 && f.label.length<=120,'invalid_field_label')
    insist(['text','choice','number','date','photo'].includes(f.type) && typeof f.required==='boolean','invalid_field_type')
    if(f.type==='choice') insist(Array.isArray(f.options) && f.options.length>=2 && f.options.length<=20 && f.options.every((s:unknown)=>typeof s==='string' && s.trim().length>0 && s.length<=100) && new Set(f.options).size===f.options.length,'invalid_field_options')
    return {key:f.key,label:f.label.trim(),type:f.type,required:f.required,...(f.type==='choice'?{options:f.options}: {})}
  })
}
export async function savePortal(env:Bindings,actor:Actor,input:Input) {
  requireCapability(actor,'site.manage')
  const id=input.text('portal',{optional:true,max:100}) || newId(), existing=await one(env,'SELECT * FROM gk_request_portals WHERE id=?',id)
  const name=input.text('name',{max:100}), mode=input.text('mode',{optional:true}) || 'authenticated', fields=fieldsOf(input.has('fields') ? input.json('fields') : existing ? JSON.parse(existing.fields_json) : [])
  insist(['authenticated','public'].includes(mode),'invalid_intake_mode')
  insist(mode!=='public' || input.flag('publicConsent'),'public_consent_required')
  const enabled=!input.flag('disabled')
  if(existing) insist(input.integer('revision',{min:1})===existing.revision,'stale',409)
  await commit(env,[...(existing?[guard(env,'stale','EXISTS(SELECT 1 FROM gk_request_portals WHERE id=? AND revision=?)',id,existing.revision)]:[]),
    stmt(env,`INSERT INTO gk_request_portals(id,name,mode,enabled,fields_json,created_by,created_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,mode=excluded.mode,enabled=excluded.enabled,fields_json=excluded.fields_json,revision=gk_request_portals.revision+1`,id,name,mode,enabled?1:0,JSON.stringify(fields),actor.id,now())],
    {actor:actor.id,action:'request.portal',subject:id,detail:{mode,enabled,fields,publicConsent:mode==='public'}})
  return {id}
}
export async function saveTarget(env:Bindings,actor:Actor,input:Input) {
  requireCapability(actor,'site.manage')
  const portal=await getPortal(env,input.text('portal')),kind=input.text('kind'),name=input.text('name',{max:160})
  insist(['asset','location','bin'].includes(kind),'invalid_target_kind')
  const asset=kind==='asset'?input.text('asset',{max:100}):null
  if(asset) insist(await one(env,'SELECT 1 FROM gk_assets WHERE id=? AND retired_at IS NULL',asset),'asset_not_found',404)
  insist(input.flag('publishConsent'),'label_consent_required')
  const id=newId()
  const custom = kind === 'location' ? await customStatements(env,actor,input,'location',id,null,true) : []
  await commit(env,[...custom,stmt(env,'INSERT INTO gk_request_targets(id,portal_id,kind,asset_id,name,created_by,created_at) VALUES(?,?,?,?,?,?,?)',id,portal.id,kind,asset,name,actor.id,now())],
    {actor:actor.id,action:'request.target',subject:id,detail:{portal:portal.id,kind,asset,name,publishConsent:true}})
  return {id}
}
export async function getPortal(env:Bindings,id:string) {
  const row=await one(env,'SELECT * FROM gk_request_portals WHERE id=?',id)
  insist(row,'portal_not_found',404)
  return {...row,fields:JSON.parse(row.fields_json) as RequestField[]}
}
export async function portalSettings(env:Bindings,actor:Actor) {
  requireCapability(actor,'site.manage')
  return {portals:(await all(env,'SELECT * FROM gk_request_portals ORDER BY created_at,id')).map(p=>({...p,fields:JSON.parse(p.fields_json)})),targets:await all(env,`SELECT t.*,a.retired_at AS asset_retired FROM gk_request_targets t LEFT JOIN gk_assets a ON a.id=t.asset_id ORDER BY t.name`)}
}
export async function intake(env:Bindings,actor:Actor|null,id:string,targetId:string) {
  const portal=await getPortal(env,id)
  insist(portal.enabled,'portal_closed',404)
  insist(actor?.role!=='agent','forbidden',403)
  insist(actor || portal.mode==='public','authentication_required',401)
  const target=await one(env,`SELECT t.id,t.kind,t.name,t.asset_id,t.retired_at,a.retired_at AS asset_retired FROM gk_request_targets t LEFT JOIN gk_assets a ON a.id=t.asset_id WHERE t.id=? AND t.portal_id=?`,targetId,id)
  insist(target,'label_unknown',404)
  insist(!target.retired_at && !target.asset_retired,'label_retired',410)
  return {portal,target}
}
export async function requestQueue(env:Bindings,actor:Actor,url:URL) {
  triager(actor)
  const impact=url.searchParams.get('impact') || ''
  const status=url.searchParams.get('status') || '', urgency=url.searchParams.get('urgency') || '', criticality=url.searchParams.get('criticality') || '', target=url.searchParams.get('target') || ''
  return await all(env,`SELECT r.id,r.number,r.status,r.urgency,r.description,r.created_at,r.version,r.asset_id,r.location,r.impact,r.team_id,r.assignee_id,r.due_date,a.criticality,t.name AS target,p.name AS portal,
    r.duplicate_of,r.work_order_id FROM gk_requests r JOIN gk_request_targets t ON t.id=r.target_id JOIN gk_request_portals p ON p.id=r.portal_id LEFT JOIN gk_assets a ON a.id=r.asset_id
    WHERE (?='' OR r.impact=?) AND (?='' OR r.status=?) AND (?='' OR r.urgency=?) AND (?='' OR a.criticality=?) AND (?='' OR r.target_id=?)
    ORDER BY CASE r.impact WHEN 'stopped' THEN 0 WHEN 'reduced' THEN 1 ELSE 2 END,CASE r.urgency WHEN 'emergency' THEN 0 WHEN 'high' THEN 1 ELSE 2 END,r.created_at,r.number`,impact,impact,status,status,urgency,urgency,criticality,criticality,target,target)
}
export async function requestDetail(env:Bindings,actor:Actor,id:string) {
  return can(actor, 'work.assign') ? triageRequestDetail(env, actor, id) : myRequestDetail(env, actor, id)
}

export const REQUEST_LIFECYCLE_JOINS = `LEFT JOIN gk_work_orders w ON w.id=r.work_order_id
  LEFT JOIN gk_requests root ON root.id=r.duplicate_of`
export const REQUEST_ACCEPTS_REPLIES = `r.erased_at IS NULL AND r.status NOT IN ('declined','abandoned')
  AND (w.id IS NOT NULL OR COALESCE(root.status,'') NOT IN ('declined','abandoned'))
  AND COALESCE(w.status,'') NOT IN ('closed','cancelled')`

export async function triageRequestDetail(env:Bindings,actor:Actor,id:string) {
  triager(actor)
  const row=await one(env,`SELECT r.*,t.name AS target,a.criticality,w.status AS work_status,(${REQUEST_ACCEPTS_REPLIES}) AS reply_open,
    (SELECT name FROM gk_teams WHERE id=r.team_id) AS routed_team,(SELECT name FROM gk_members WHERE id=r.assignee_id) AS routed_person,
    (SELECT name FROM gk_teams WHERE id=r.escalation_team_id) AS escalation_team,
    (SELECT name FROM gk_members WHERE id=r.escalation_assignee_id) AS escalation_assignee,
    EXISTS(SELECT 1 FROM gk_request_email_deliveries e WHERE e.request_id=r.id) AS reported_by_email
    FROM gk_requests r JOIN gk_request_targets t ON t.id=r.target_id LEFT JOIN gk_assets a ON a.id=r.asset_id
    ${REQUEST_LIFECYCLE_JOINS} WHERE r.id=?`,id)
  insist(row,'request_not_found',404)
  const {submission_key:_,fingerprint:__,...safe}=row
  return {...safe,answers:JSON.parse(row.answers_json),form:JSON.parse(row.form_json),
    ...await requestConversation(env, id, true),
    clock:await requestClock(env,row),
    linked:await all(env,'SELECT id,number,status,work_order_id FROM gk_requests WHERE duplicate_of=? OR id=?',row.duplicate_of || row.id,row.duplicate_of || row.id)}
}

export const canFollowRequests = (actor: Actor) => actor.role !== 'agent' && !actor.service
export const DEFAULT_COMPLETION_SUMMARY = 'Maintenance work for this report was completed and approved.'

const requesterColumns = `r.id,r.number,r.status,r.description,r.created_at,t.name AS target,
  root.status AS root_status,w.status AS work_status,w.waiting_status,w.closed_at,
  EXISTS(SELECT 1 FROM gk_request_events e WHERE e.request_id=r.id AND e.kind IN ('assess','ask_details','approve','duplicate')) AS acknowledged`
const requesterFrom = `FROM gk_requests r JOIN gk_request_targets t ON t.id=r.target_id
  ${REQUEST_LIFECYCLE_JOINS}`

function requesterStatus(row: Row) {
  if (row.status === 'declined' || row.status === 'abandoned' || row.work_status === 'cancelled') return 'Declined'
  if (row.work_status === 'closed') return 'Resolved'
  if (row.work_status) return row.waiting_status && ['open','in_progress','returned'].includes(row.work_status) ? 'Waiting' : 'Planned'
  const status = row.root_status ?? row.status
  if (status === 'declined' || status === 'abandoned') return 'Declined'
  if (status === 'needs_details') return 'Waiting'
  if (status === 'approved') return 'Planned'
  return row.acknowledged ? 'Acknowledged' : 'Submitted'
}

export async function myRequests(env: Bindings, actor: Actor) {
  insist(canFollowRequests(actor), 'forbidden', 403)
  const rows = await all(env, `SELECT ${requesterColumns} ${requesterFrom} WHERE r.requester_id=? AND r.erased_at IS NULL ORDER BY r.number DESC`, actor.id)
  return rows.map(row => ({ id: row.id, number: row.number, target: row.target, description: row.description, created_at: row.created_at, status: requesterStatus(row) }))
}

export async function myRequestDetail(env: Bindings, actor: Actor, id: string) {
  insist(canFollowRequests(actor), 'forbidden', 403)
  // Late duplicates can use the outcome already shared for this work at approval.
  // Private review reasons and conversation messages never supply a summary.
  const row = await one(env, `SELECT ${requesterColumns},
    r.contact,r.urgency,r.version,r.answers_json,r.form_json,r.assignee_id,r.team_id,
    EXISTS(SELECT 1 FROM gk_request_email_deliveries e WHERE e.request_id=r.id) AS reported_by_email,
    (SELECT e.text FROM gk_requests source JOIN gk_request_events e ON e.request_id=source.id
      WHERE source.work_order_id=w.id AND source.erased_at IS NULL AND e.kind='completion_summary' AND e.at=w.closed_at
      ORDER BY (source.id=r.id) DESC,e.seq DESC LIMIT 1) AS summary
    ${requesterFrom} WHERE r.id=? AND r.requester_id=? AND r.erased_at IS NULL`, id, actor.id)
  insist(row, 'forbidden', 403)
  const status = requesterStatus(row)
  return { id: row.id, number: row.number, target: row.target, description: row.description, contact: row.contact,
    urgency: row.urgency, version: row.version, created_at: row.created_at, status: row.status, requesterStatus: status,
    reported_by_email: row.reported_by_email, assignee_id: row.assignee_id, team_id: row.team_id,
    answers: JSON.parse(row.answers_json), form: JSON.parse(row.form_json) as RequestField[],
    clock: null, linked: [],
    ...await requestConversation(env, id, false),
    completion: status === 'Resolved' ? { at: row.closed_at, summary: row.summary || DEFAULT_COMPLETION_SUMMARY } : null }
}

async function requestConversation(env: Bindings, id: string, staff: boolean) {
  const files = await all(env, 'SELECT id,field_key,filename,media_type,size,sha256,event_seq FROM gk_request_files WHERE request_id=? ORDER BY id', id)
  const timeline = await all(env, `SELECT e.seq,e.kind,${staff ? 'e.text' : "CASE WHEN e.kind IN ('submitted','ask_details','details_supplied','requester_message','triage_message') THEN e.text ELSE '' END"} AS text,e.at,m.name AS actor
    FROM gk_request_events e LEFT JOIN gk_members m ON m.id=e.actor WHERE e.request_id=?
    ${staff ? '' : "AND e.kind IN ('submitted','assess','ask_details','details_supplied','requester_message','triage_message','approve','decline','abandon','duplicate','work_created')"}
    ORDER BY e.seq`, id)
  return { files: files.filter(file => file.event_seq === null).map(({ event_seq, ...file }) => file),
    timeline: timeline.map(({ seq, ...event }) => ({ ...event, files: files.filter(file => file.event_seq === seq).map(({ event_seq, ...file }) => file) })) }
}

export async function requestPhoto(input:Input,name:string,optional:boolean) {
  const file=await input.file(name,{optional,maxBytes:1_500_000})
  if(!file) return null
  return requestPhotoBytes(file.filename,file.bytes,name==='photo'?null:name.slice(6))
}
export async function requestPhotoBytes(filename:string,bytes:Uint8Array,field:string|null=null) {
  const clean=sanitiseRequestPhoto(bytes)
  return {id:newId(),field,filename,mediaType:clean.mediaType,sha256:await sha256Hex(clean.bytes),bytes:clean.bytes}
}

type NewRequest = {
  id: string; portalId: string; target: Row; requester: string | null
  description: string; urgency: string; contact: string
  answers: Record<string,string>; fields: RequestField[]; keyHash: string; fingerprint: string
  files: Awaited<ReturnType<typeof requestPhotoBytes>>[]
}
export function requestRecords(env:Bindings,{id,portalId,target,requester,description,urgency,contact,answers,fields,keyHash,fingerprint,files}:NewRequest) {
  return [
    stmt(env,`INSERT INTO gk_requests(id,number,portal_id,target_id,asset_id,location,description,urgency,contact,requester_id,answers_json,form_json,submission_key,fingerprint,created_at)
      VALUES(?,(SELECT COALESCE(MAX(number),0)+1 FROM gk_requests),?,?,?,?,?,?,?,?,?,?,?,?,?)`,id,portalId,target.id,target.asset_id,target.kind==='asset'?null:target.name,description,urgency,contact,requester,JSON.stringify(answers),JSON.stringify(fields),keyHash,fingerprint,now()),
    stmt(env,`INSERT INTO gk_request_clocks(request_id,policy_json) SELECT ?,policy_json FROM gk_request_response_policies WHERE urgency=? ORDER BY revision DESC LIMIT 1`,id,urgency),
    ...files.map(f=>storeRequestPhoto(env,id,f)),
    stmt(env,"INSERT INTO gk_request_events(request_id,kind,text,actor,at) VALUES(?,'submitted',?,?,?)",id,description,requester,now()),
  ]
}

export function storeRequestPhoto(env: Bindings, request: string, photo: NonNullable<Awaited<ReturnType<typeof requestPhoto>>>, inMessage = false) {
  return stmt(env, `INSERT INTO gk_request_files(id,request_id,field_key,filename,media_type,size,sha256,bytes,event_seq)
    VALUES(?,?,?,?,?,?,?,?,${inMessage ? '(SELECT MAX(seq) FROM gk_request_events WHERE request_id=?)' : 'NULL'})`,
    photo.id, request, photo.field, photo.filename, photo.mediaType, photo.bytes.length, photo.sha256, photo.bytes, ...(inMessage ? [request] : []))
}
export async function submitRequest(env:Bindings,actor:Actor|null,portalId:string,input:Input,request:Request) {
  const targetId=input.text('target',{max:100}),key=input.text('submissionKey',{max:100});insist(UUID.test(key),'invalid_submission_key')
  const keyHash=await sha256Hex(key)
  const prior=await one(env,'SELECT id,number,fingerprint,form_json,erased_at FROM gk_requests WHERE portal_id=? AND submission_key=?',portalId,keyHash)
  insist(!prior?.erased_at,'request_erased',410)
  // Accepted requests keep their original form revision. A later required field,
  // closed intake or retired asset must not turn a lost-response retry into a
  // second business event. Only a matching original payload returns its receipt.
  const {portal,target}=prior?{portal:await getPortal(env,portalId),target:await one(env,'SELECT * FROM gk_request_targets WHERE id=? AND portal_id=?',targetId,portalId)}:await intake(env,actor,portalId,targetId)
  insist(target,'label_unknown',404)
  const description=input.text('description',{max:2000}),contact=input.text('contact',{max:200})
  const urgency=input.text('urgency');insist(['normal','high','emergency'].includes(urgency),'invalid_urgency')
  insist(!input.text('website',{optional:true,max:500}),'intake_refused',429)
  const fields:RequestField[]=prior?JSON.parse(prior.form_json):portal.fields, answers:Record<string,string>={}, files=[]
  const main=await requestPhoto(input,'photo',true);if(main) files.push(main)
  for(const f of fields) {
    if(f.type==='photo') {const file=await requestPhoto(input,`field_${f.key}`,!f.required);if(file) files.push(file);continue}
    const value=input.text(`field_${f.key}`,{optional:!f.required,max:f.type==='text'?1000:100})
    if(value) {
      if(f.type==='choice') insist(f.options!.includes(value),'invalid_field_choice')
      if(f.type==='date') insist(isDate(value),'invalid_field_date')
      if(f.type==='number') insist(/^-?\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value)),'invalid_field_number')
      answers[f.key]=value
    }
  }
  insist(files.length<=5,'too_many_photos')
  const fingerprint=await sha256Hex(JSON.stringify({target:target.id,description,contact,urgency,answers,files:files.map(f=>[f.field,f.filename,f.sha256]),requester:actor?.id??null}))
  const receipt=(row:Row)=>({id:row.id,number:row.number,receipt:`/request/${portalId}/received/${key}`})
  if(prior) {insist(prior.fingerprint===fingerprint,'submission_key_reused',409);return receipt(prior)}
  const id=newId(),bucket=Math.floor(now()/3_600_000),network=await sha256Hex(`${env.SESSION_SECRET}:${request.headers.get('cf-connecting-ip') || 'unknown'}:${bucket}`)
  const networkBucket=`${portalId}:${bucket}:${network}`,siteBucket=`site:${bucket}`
  const statements=[
    stmt(env,'INSERT INTO gk_request_limits(bucket,count) VALUES(?,1) ON CONFLICT(bucket) DO UPDATE SET count=count+1',networkBucket),
    stmt(env,'INSERT INTO gk_request_limits(bucket,count) VALUES(?,1) ON CONFLICT(bucket) DO UPDATE SET count=count+1',siteBucket),
    guard(env,'intake_rate_limited','(SELECT count FROM gk_request_limits WHERE bucket=?)<=5 AND (SELECT count FROM gk_request_limits WHERE bucket=?)<=100',networkBucket,siteBucket),
    stmt(env,'DELETE FROM gk_request_limits WHERE bucket NOT LIKE ? AND bucket NOT LIKE ?',`%:${bucket}:%`,`site:${bucket}`),
    guard(env,'portal_changed','EXISTS(SELECT 1 FROM gk_request_portals WHERE id=? AND revision=? AND enabled=1)',portalId,portal.revision),
    guard(env,'label_retired',`EXISTS(SELECT 1 FROM gk_request_targets t LEFT JOIN gk_assets a ON a.id=t.asset_id WHERE t.id=? AND t.retired_at IS NULL AND a.retired_at IS NULL)`,target.id),
    ...requestRecords(env,{id,portalId,target,requester:actor?.id??null,description,urgency,contact,answers,fields,keyHash,fingerprint,files}),
  ]
  try {
    await commit(env,statements,{actor:actor?.id??'anonymous',action:'request.submit',subject:id,detail:{portal:portalId,target:target.id,contactVerified:false,files:files.map(f=>({id:f.id,sha256:f.sha256}))}})
  } catch(error) {
    const raced=await one(env,'SELECT id,number,fingerprint FROM gk_requests WHERE portal_id=? AND submission_key=?',portalId,keyHash)
    if(raced) {insist(raced.fingerprint===fingerprint,'submission_key_reused',409);return receipt(raced)}
    if(error instanceof GasketError && error.code==='intake_rate_limited') {
      await commit(env,[],{actor:'anonymous',action:'request.limit',subject:portalId,detail:{code:'intake_rate_limited'}})
      throw new GasketError('intake_rate_limited',429)
    }
    if(error instanceof GasketError && error.code==='label_retired') throw new GasketError('label_retired',410)
    throw error
  }
  return receipt((await one(env,'SELECT id,number FROM gk_requests WHERE id=?',id))!)
}
export async function confirmation(env:Bindings,portal:string,key:string) {
  insist(UUID.test(key),'receipt_not_found',404)
  const row=await one(env,'SELECT number FROM gk_requests WHERE portal_id=? AND submission_key=?',portal,await sha256Hex(key))
  insist(row,'receipt_not_found',404)
  return row.number as number
}
export async function requestFile(env:Bindings,actor:Actor,id:string) {
  const file=await one(env,'SELECT * FROM gk_request_files WHERE id=?',id);insist(file,'file_not_found',404)
  const r=await one(env,'SELECT requester_id,work_order_id FROM gk_requests WHERE id=? AND erased_at IS NULL',file.request_id)
  insist(r && (can(actor,'work.assign') || (canFollowRequests(actor) && r.requester_id===actor.id) ||
    (file.event_seq===null && r.work_order_id && await requestWorkAccess(env,actor,r.work_order_id))),'forbidden',403)
  return new Response(new Uint8Array(file.bytes),{headers:{'content-type':file.media_type,'content-disposition':`inline; filename="${file.filename.replace(/[^\x20-\x7e]|["\\]/g,'_')}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,'cache-control':'private, no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"}})
}

export async function addRequestField(env:Bindings,actor:Actor,input:Input) {
  requireCapability(actor,'site.manage')
  const p=await getPortal(env,input.text('portal'))
  insist(input.integer('revision',{min:1})===p.revision,'stale',409)
  const type=input.text('type'),label=input.text('label',{max:120}),key='field_'+newId().replaceAll('-','').slice(0,12)
  const options=input.text('options',{optional:true,max:2000}).split('\n').map(s=>s.trim()).filter(Boolean)
  return savePortal(env,actor,Input.of({portal:p.id,name:p.name,revision:p.revision,mode:p.mode,disabled:!p.enabled,publicConsent:p.mode==='public',fields:[...p.fields,{key,label,type,required:input.flag('required'),...(type==='choice'?{options}:{})}]}))
}
