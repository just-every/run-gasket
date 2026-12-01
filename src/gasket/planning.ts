import { resourceAuthority } from './resource-authority'
import type { Bindings } from '../auth.server'
import { humanMemberSql, requireCapability, siteZone, type Actor } from './actor'
import { all, commit, guard, insist, newId, now, one, stmt, type Row } from './core'
import { QUALIFICATION_PROVENANCE } from './safety'
import { addDays, isDate, isLocalTime, localNow, minutesBetween, zonedInstant } from './dates'
import { assigneeFits } from './crew'
import { fits } from './bom'
import { RESERVED } from './reservations'
import { canonicalSql } from './part-identity'
import { shutdownMoveNotices } from './chasing'
import { fromMilli, woDigits } from './quantity'
import { RECEIPT_BALANCE } from './receipt-stock'
import type { Input } from './input'

const OPEN = "('open','in_progress','returned')"
const revision = async (env: Bindings) => (await one(env, 'SELECT revision FROM gk_planning_state WHERE singleton=1')).revision as number
const lock = (env: Bindings, seen: number) => guard(env, 'stale', 'EXISTS(SELECT 1 FROM gk_planning_state WHERE singleton=1 AND revision=?)', seen)
const bump = (env: Bindings) => stmt(env, 'UPDATE gk_planning_state SET revision=revision+1 WHERE singleton=1')
const active = (env: Bindings, member: string) => one(env, "SELECT id FROM gk_members WHERE id=? AND status='active' AND role IN ('owner','lead','maintainer')", member)
const overlap = (a: Row, b: Row) => a.starts < b.ends && a.ends > b.starts
const span = (input: Input, sameDay = true) => {
  const starts = input.text('starts'), ends = input.text('ends')
  insist(isLocalTime(starts) && isLocalTime(ends) && starts < ends && (!sameDay || starts.slice(0,10) === ends.slice(0,10)), 'invalid_planning_window')
  return { starts, ends }
}

type Period = ReturnType<typeof span>
type RepairQualification = { qualificationId: string; qualification: string; expires: string }
type RepairPerson = { id: string; name: string; qualifications: RepairQualification[] }
type RepairTool = { id: string; name: string; identifier: string; calibrationDue: string }

/** Find the earliest continuous fit inside an explicit production window, in the site clock. */
export async function repairSlot(env: Bindings, input: Input, work: { id: string; team: string | null; trade: string | null },
  requiredTools: string[], requiredQualifications: string[], safetyQualification?: string) {
  const window = span(input)
  const duration = input.integer('durationMinutes', { min: 1, max: minutesBetween(window.starts, window.ends) })!
  const day = window.ends.slice(0, 10)
  const zone = await siteZone(env)
  const current = localNow(zone, Math.ceil(now() / 60_000) * 60_000)
  const firstStart = current > window.starts ? current : window.starts
  if (firstStart >= window.ends) return null
  const [qualifications, tools, windows, bookings] = await Promise.all([
    all<Omit<RepairPerson, 'qualifications'> & RepairQualification>(env, `SELECT m.id,m.name,q.record_id AS qualificationId,q.name AS qualification,q.expires_on AS expires
      FROM gk_qualifications q JOIN gk_members m ON m.id=q.member_id
      WHERE q.name IN (SELECT value FROM json_each(?)) AND q.expires_on>=?
        AND (q.name<>? OR q.expires_on>?)
        AND m.role IN ('owner','lead','maintainer') AND ${humanMemberSql('m')}
        AND (? IS NULL OR EXISTS(SELECT 1 FROM gk_team_members tm WHERE tm.member_id=m.id AND tm.team_id=?))
        AND (? IS NULL OR EXISTS(SELECT 1 FROM gk_team_members tm JOIN gk_teams t ON t.id=tm.team_id WHERE tm.member_id=m.id AND t.trade=? COLLATE NOCASE))
      ORDER BY m.name COLLATE NOCASE,m.id,q.name`, JSON.stringify(requiredQualifications), day, safetyQualification ?? '', day,
      work.team, work.team, work.trade, work.trade),
    all<RepairTool>(env, 'SELECT id,name,identifier,calibration_due AS calibrationDue FROM gk_planning_tools WHERE calibration_due>=?', day),
    all<Period & { id: string; member_id: string; kind: string }>(env,
      'SELECT id,member_id,starts,ends,kind FROM gk_planning_windows WHERE starts<? AND ends>? ORDER BY starts,id', window.ends, firstStart),
    all<Period & { member_id: string; tool_id: string | null }>(env, `SELECT s.starts,s.ends,s.member_id,b.tool_id
      FROM gk_planning_slots s JOIN gk_work_orders w ON w.id=s.work_order_id
      LEFT JOIN gk_planning_bookings b ON b.work_order_id=s.work_order_id
      WHERE s.work_order_id<>? AND w.status IN ${OPEN} AND s.starts<? AND s.ends>?`, work.id, window.ends, firstStart),
  ])
  const byName = new Map(tools.map(tool => [tool.name.toLowerCase(), tool]))
  const selectedTools = [...new Set(requiredTools.map(name => name.toLowerCase()))].map(name => byName.get(name))
  if (!selectedTools.length || !selectedTools.every(tool => tool !== undefined)) return null
  const toolIds = new Set(selectedTools.map(tool => tool.id))
  const toolBookings = bookings.filter(row => row.tool_id && toolIds.has(row.tool_id))
  const people = new Map<string, RepairPerson>()
  for (const { id, name, ...qualification } of qualifications) {
    const person = people.get(id) ?? { id, name, qualifications: [] }
    person.qualifications.push(qualification)
    people.set(id, person)
  }
  const addMinutes = (start: string) => new Date(Date.parse(start + 'Z') + duration * 60_000).toISOString().slice(0, 16)
  let best: (Period & { technician: RepairPerson; tools: RepairTool[]; availability: Period & { id: string } }) | null = null
  for (const technician of people.values()) {
    if (technician.qualifications.length !== requiredQualifications.length) continue
    const ownWindows = windows.filter(row => row.member_id === technician.id)
    const busy = [...ownWindows.filter(row => row.kind === 'absent'), ...toolBookings, ...bookings.filter(row => row.member_id === technician.id)]
      .sort((a, b) => a.starts.localeCompare(b.starts))
    for (const { id, starts, ends } of ownWindows.filter(row => row.kind === 'available')) {
      let start = starts > firstStart ? starts : firstStart
      const limit = ends < window.ends ? ends : window.ends
      for (const block of busy) {
        if (start < block.ends && minutesBetween(start, block.starts) < duration) start = block.ends
      }
      if (minutesBetween(start, limit) >= duration && (!best || start < best.starts)) {
        best = { starts: start, ends: addMinutes(start), technician, tools: selectedTools, availability: { id, starts, ends } }
      }
    }
  }
  return best && { ...best, window, duration, zone }
}

/** Entered qualification references, never issuing-body verification by Gasket. */
export async function saveQualification(env: Bindings, actor: Actor, input: Input) {
  const member = input.text('member'), name = input.text('name', {max:80}), expires = input.text('expires'), reference = input.text('reference', {max:200})
  const authority=await resourceAuthority(env,actor,'qualification',member,name)
  insist(await active(env, member), 'member_not_assignable', 409)
  insist(isDate(expires), 'invalid_expiry')
  insist(actor.role==='owner'||(!input.present('remind')&&!input.present('remindDays')),'reminder_consent_owner_only',403)
  const seen = await revision(env)
  const previous=await one(env,'SELECT * FROM gk_qualifications WHERE member_id=? AND name=?',member,name)
  const remindDays=actor.role==='owner'?(input.flag('remind')?input.integer('remindDays',{max:365}):null):(previous?.remind_days??null)
  const unchanged=previous && previous.expires_on===expires && previous.reference===reference
  const identity=unchanged?previous.record_id:newId()
  await commit(env, [authority,lock(env,seen), stmt(env, 'INSERT INTO gk_qualifications(member_id,name,expires_on,reference,record_id,recorded_at,recorded_by,remind_days) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(member_id,name) DO UPDATE SET expires_on=excluded.expires_on,reference=excluded.reference,record_id=excluded.record_id,recorded_at=excluded.recorded_at,recorded_by=excluded.recorded_by,remind_days=excluded.remind_days', member,name,expires,reference,identity,unchanged?previous.recorded_at:now(),unchanged?previous.recorded_by:actor.id,remindDays), bump(env)],
    {actor:actor.id, action:'planning.qualification',subject:member,detail:{name,expires,reference,remindDays,recordId:identity,previous}})
  return {id:member}
}

export async function savePlanningTool(env: Bindings, actor: Actor, input: Input) {
  const id = input.text('id',{optional:true}) || newId(), name = input.text('name',{max:120}), identifier = input.text('identifier',{max:120}), due = input.text('calibrationDue')
  const authority=await resourceAuthority(env,actor,'tool','',name)
  insist(isDate(due), 'invalid_calibration_due')
  const seen = input.integer('revision',{min:1})!
  const existing = await one(env,'SELECT * FROM gk_planning_tools WHERE id=?',id)
  insist(!input.has('id') || existing, 'tool_not_found',404)
  insist(!existing || existing.name===name, 'tool_name_immutable',409)
  insist(!await one(env,'SELECT 1 FROM gk_planning_tools WHERE name=? COLLATE NOCASE AND id<>?',name,id), 'tool_name_taken',409)
  await commit(env,[authority,lock(env,seen),stmt(env,'INSERT INTO gk_planning_tools(id,name,identifier,calibration_due) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET identifier=excluded.identifier,calibration_due=excluded.calibration_due',id,name,identifier,due),bump(env)],
    {actor:actor.id,action:'planning.tool',subject:id,detail:{name,identifier,due,previous:existing}})
  return {id}
}

/** Retirement removes eligibility, retaining the complete record and released bookings. */
export async function retirePlanningResource(env: Bindings, actor: Actor, input: Input) {
  const kind=input.text('kind'), reason=input.text('reason',{max:500}), seen=input.integer('revision',{min:1})!
  insist(['qualification','tool'].includes(kind),'invalid_resource_kind')
  const member=kind==='qualification'?input.text('member'):'', name=kind==='qualification'?input.text('name'):''
  const record=kind==='qualification'
    ?await one(env,'SELECT * FROM gk_qualifications WHERE member_id=? AND name=?',member,name)
    :await one(env,'SELECT * FROM gk_planning_tools WHERE id=?',input.text('id'))
  insist(record,'resource_not_found',404)
  const authority=await resourceAuthority(env,actor,kind,member,kind==='qualification'?name:record.name)
  const bookings=kind==='tool'?await all(env,'SELECT * FROM gk_planning_bookings WHERE tool_id=?',record.id):[]
  const id=newId(), snapshot={...record,...(kind==='tool'?{bookings}:{})}
  await commit(env,[authority,lock(env,seen),
    stmt(env,'INSERT INTO gk_retired_resources VALUES(?,?,?,?,?,?,?)',id,kind,kind==='tool'?record.id:record.record_id,JSON.stringify(snapshot),now(),actor.id,reason),
    ...(kind==='tool'?[stmt(env,'DELETE FROM gk_planning_bookings WHERE tool_id=?',record.id),stmt(env,'DELETE FROM gk_planning_tools WHERE id=?',record.id)]
      :[stmt(env,'DELETE FROM gk_qualifications WHERE member_id=? AND name=?',member,name)]),bump(env)],
    {actor:actor.id,action:'planning.retire',subject:id,detail:{kind,reason,snapshot}})
  return {id}
}

export async function savePlanningWindow(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor,'work.assign')
  const member=input.text('member'), kind=input.text('kind'), reason=input.text('reason',{max:200}), period=span(input), id=newId(), seen=input.integer('revision',{min:1})!
  insist(['available','absent'].includes(kind),'invalid_window_kind')
  insist(await active(env,member),'member_not_assignable',409)
  const windows=await all(env,'SELECT * FROM gk_planning_windows WHERE member_id=? AND kind=?',member,kind)
  insist(!windows.some(row=>overlap(row,period)), 'window_overlaps',409)
  await commit(env,[lock(env,seen),stmt(env,'INSERT INTO gk_planning_windows(id,member_id,starts,ends,kind,reason) VALUES(?,?,?,?,?,?)',id,member,period.starts,period.ends,kind,reason),bump(env)],
    {actor:actor.id,action:'planning.window',subject:id,detail:{member,kind,...period,reason}})
  return {id}
}

export async function removePlanningWindow(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor,'work.assign')
  const id=input.text('id'), reason=input.text('reason',{max:200}), seen=input.integer('revision',{min:1})!
  insist(await one(env,'SELECT 1 FROM gk_planning_windows WHERE id=?',id),'window_not_found',404)
  await commit(env,[lock(env,seen),stmt(env,'DELETE FROM gk_planning_windows WHERE id=?',id),bump(env)],{actor:actor.id,action:'planning.window.remove',subject:id,detail:{reason}})
  return {id}
}

export async function saveRequirements(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor,'work.assign')
  const work=input.text('workOrder'), names=input.text('qualifications',{optional:true,max:1000}).split(',').map(s=>s.trim()).filter(Boolean), seen=input.integer('revision',{min:1})!
  insist(names.length<=20 && names.every(n=>n.length<=80),'invalid_qualifications')
  insist(await one(env,`SELECT 1 FROM gk_work_orders WHERE id=? AND status IN ${OPEN}`,work),'work_order_not_open',409)
  await commit(env,[lock(env,seen),stmt(env,'INSERT INTO gk_work_requirements(work_order_id,qualifications) VALUES(?,?) ON CONFLICT(work_order_id) DO UPDATE SET qualifications=excluded.qualifications',work,JSON.stringify([...new Set(names)])),bump(env)],
    {actor:actor.id,action:'planning.requirements',subject:work,detail:{qualifications:names}})
  return {id:work}
}

export async function publishShutdown(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor,'work.assign')
  const seen = input.integer('revision',{min:1})!, label = input.text('label',{max:120})
  const period = span(input,false), id = newId()
  await commit(env,[lock(env,seen),
    stmt(env,'INSERT INTO gk_shutdown_windows(id,label,starts,ends,published_by,published_at) VALUES(?,?,?,?,?,?)',
      id,label,period.starts,period.ends,actor.id,now()),bump(env)],
    {actor:actor.id,action:'planning.shutdown.publish',subject:id,detail:{label,...period}})
  return {id}
}

export async function moveShutdown(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor,'work.assign')
  const seen = input.integer('revision',{min:1})!, id = input.text('shutdown')
  const period = span(input,false), reason = input.text('reason',{max:500})
  const window = await one(env,'SELECT * FROM gk_shutdown_windows WHERE id=?',id)
  insist(window,'shutdown_not_found',404)
  insist(seen === await revision(env),'stale',409)
  if (period.starts === window.starts && period.ends === window.ends) return {id}
  const move = newId()
  // Use the slots present in the batch, so a simultaneous work transition or handoff cannot leave a phantom booking or notice.
  await commit(env,[lock(env,seen),
    stmt(env,`INSERT INTO gk_shutdown_moves(id,shutdown_id,previous_starts,previous_ends,starts,ends,reason,moved_by,moved_at)
      VALUES(?,?,?,?,?,?,?,?,?)`,move,id,window.starts,window.ends,period.starts,period.ends,reason,actor.id,now()),
    stmt(env,`INSERT INTO gk_shutdown_slot_history(move_id,work_order_id,member_id,starts,ends,tools)
      SELECT ?,s.work_order_id,s.member_id,s.starts,s.ends,
        (SELECT json_group_array(b.tool_id) FROM gk_planning_bookings b WHERE b.work_order_id=s.work_order_id)
      FROM gk_planning_slots s WHERE s.shutdown_id=?`,move,id),
    shutdownMoveNotices(env,move,window,period),
    stmt(env,'DELETE FROM gk_planning_slots WHERE work_order_id IN (SELECT work_order_id FROM gk_shutdown_slot_history WHERE move_id=?)',move),
    stmt(env,'UPDATE gk_shutdown_windows SET starts=?,ends=? WHERE id=?',period.starts,period.ends,id),bump(env)],
    {actor:actor.id,action:'planning.shutdown.move',subject:id,detail:{move,previous:{starts:window.starts,ends:window.ends},...period,reason}})
  return {id,move}
}

const receiptLines = `SELECT r.id AS revision_id,r.revision,p.number,CAST(line.key AS INTEGER) AS line_index,
    json_extract(line.value,'$.description') AS description
  FROM gk_purchase_orders p JOIN gk_purchase_revisions r ON r.order_id=p.id
  JOIN gk_purchase_approvals a ON a.revision_id=r.id
  JOIN json_each(r.snapshot,'$.lines') line ON json_extract(line.value,'$.kind')='part'
  WHERE (r.revision=p.current_revision OR EXISTS(SELECT 1 FROM gk_purchase_sends s WHERE s.revision_id=r.id
    AND s.state IN ('accepted','development','uncertain','unconfirmed')))`

export async function changePlanningDependency(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor,'work.assign')
  const work = input.text('workOrder'), seen = input.integer('revision',{min:1})!
  const remove = input.text('remove',{optional:true}), predecessor = input.text('predecessor',{optional:true})
  const receipt = input.text('receipt',{optional:true}), id = remove || newId()
  insist([remove,predecessor,receipt].filter(Boolean).length === 1,'invalid_planning_dependency')
  insist(seen === await revision(env),'stale',409)
  const statements = [lock(env,seen),
    guard(env,'work_order_not_open',`EXISTS(SELECT 1 FROM gk_work_orders WHERE id=? AND status IN ${OPEN})`,work)]
  if (remove) {
    statements.push(guard(env,'planning_dependency_not_found','EXISTS(SELECT 1 FROM gk_planning_dependencies WHERE id=? AND work_order_id=?)',id,work),
      stmt(env,'DELETE FROM gk_planning_dependencies WHERE id=? AND work_order_id=?',id,work))
  } else {
    statements.push(guard(env,'unschedule_before_adding_dependency','NOT EXISTS(SELECT 1 FROM gk_planning_slots WHERE work_order_id=?)',work))
    let purchaseRevision: string | null = null, lineIndex: number | null = null
    if (predecessor) {
      insist(await one(env,"SELECT 1 FROM gk_work_orders WHERE id=? AND status NOT IN ('cancelled','merged')",predecessor),'predecessor_not_found',404)
      insist(!await one(env,`WITH RECURSIVE chain(id) AS (
        SELECT ? UNION SELECT d.predecessor_id FROM gk_planning_dependencies d JOIN chain c ON d.work_order_id=c.id WHERE d.predecessor_id IS NOT NULL
      ) SELECT 1 FROM chain WHERE id=?`,predecessor,work),'planning_dependency_cycle',409)
    } else {
      const line = await one(env,`${receiptLines} AND (r.id || ':' || line.key)=?`,receipt)
      insist(line,'receipt_dependency_not_found',404)
      purchaseRevision = line.revision_id
      lineIndex = line.line_index
    }
    statements.push(guard(env,'planning_dependency_exists',`NOT EXISTS(SELECT 1 FROM gk_planning_dependencies
      WHERE work_order_id=? AND predecessor_id IS ? AND purchase_revision_id IS ? AND line_index IS ?)`,work,predecessor || null,purchaseRevision,lineIndex),
      stmt(env,'INSERT INTO gk_planning_dependencies(id,work_order_id,predecessor_id,purchase_revision_id,line_index) VALUES(?,?,?,?,?)',
        id,work,predecessor || null,purchaseRevision,lineIndex))
  }
  await commit(env,[...statements,bump(env)],{actor:actor.id,action:remove?'planning.dependency.remove':'planning.dependency.add',
    subject:work,detail:{dependency:id,predecessor:predecessor || null,receipt:receipt || null}})
  return {id}
}

type Dependency = { id: string; work_order_id: string; kind: 'predecessor' | 'receipt'; label: string; ready: boolean }
type ShutdownMove = {
  id: string; shutdown_id: string; previous_starts: string; previous_ends: string; starts: string; ends: string
  reason: string; moved_by: string; moved_by_name: string; moved_at: number
}
type ShutdownBooking = {
  move_id: string; work_order_id: string; member_id: string; starts: string; ends: string; tools: string
  number: number; title: string; member: string
}

export async function workDependencies(env: Bindings, work?: string): Promise<Dependency[]> {
  const rows = await all(env,`SELECT d.*,w.number,w.title,w.status,p.number AS purchase_number,r.revision,
    json_extract(line.value,'$.description') AS description,json_extract(line.value,'$.unit') AS unit,
    json_extract(line.value,'$.quantityMilli') AS required_milli,
    (SELECT COALESCE(SUM(balance.usable_milli),0) FROM (${RECEIPT_BALANCE}
      JOIN gk_receipts delivery ON delivery.id=l.receipt_id
      WHERE delivery.revision_id=d.purchase_revision_id AND l.line_index=d.line_index GROUP BY l.id) balance) AS usable_milli
    FROM gk_planning_dependencies d
    LEFT JOIN gk_work_orders w ON w.id=d.predecessor_id
    LEFT JOIN gk_purchase_revisions r ON r.id=d.purchase_revision_id
    LEFT JOIN gk_purchase_orders p ON p.id=r.order_id
    LEFT JOIN json_each(r.snapshot,'$.lines') line ON line.key=d.line_index
    ${work ? 'WHERE d.work_order_id=?' : `WHERE d.work_order_id IN (SELECT id FROM gk_work_orders WHERE status IN ${OPEN})`}
    ORDER BY d.id`,...(work ? [work] : []))
  return rows.map(row => ({
    id:row.id, work_order_id:row.work_order_id, kind:row.predecessor_id?'predecessor':'receipt',
    label:row.predecessor_id?`${row.title} (WO-${woDigits(row.number)})`
      :`PO-${row.purchase_number} rev ${row.revision} · ${row.description} (${fromMilli(row.usable_milli)} of ${fromMilli(row.required_milli)} ${row.unit} usable)`,
    ready:row.predecessor_id?row.status==='closed':row.usable_milli>=row.required_milli,
  }))
}

const dependencyConflicts = (dependencies: Dependency[]) => dependencies.filter(d=>!d.ready).map(d=>
  d.kind==='predecessor'?`Predecessor must close: ${d.label}`:`Parts receipt outstanding: ${d.label}`)
const fitsShutdown = (period: Row, window: Row | null) => window && period.starts >= window.starts && period.ends <= window.ends

async function constraints(env: Bindings, work: Row, period: Row, member: string, toolIds: string[]) {
  const conflicts: string[]=[]
  if(!await active(env,member)) conflicts.push('member_not_assignable')
  if(work.team_id&&!await one(env,'SELECT 1 FROM gk_team_members WHERE team_id=? AND member_id=?',work.team_id,member)) conflicts.push('assignee_not_in_team')
  if(work.trade&&!await one(env,'SELECT 1 FROM gk_team_members m JOIN gk_teams t ON t.id=m.team_id WHERE m.member_id=? AND t.trade=? COLLATE NOCASE',member,work.trade)) conflicts.push(`trade_required: ${work.trade}`)
  const windows=await all(env,'SELECT * FROM gk_planning_windows WHERE member_id=?',member)
  if(!windows.some(w=>w.kind==='available'&&w.starts<=period.starts&&w.ends>=period.ends)) conflicts.push('outside_availability')
  if(windows.some(w=>w.kind==='absent'&&overlap(w,period))) conflicts.push('person_absent')
  const requirements=await one(env,'SELECT qualifications FROM gk_work_requirements WHERE work_order_id=?',work.id)
  const names: string[]=JSON.parse(requirements?.qualifications??'[]')
  const quals=await all(env,'SELECT * FROM gk_qualifications WHERE member_id=?',member)
  for(const name of names) if(!quals.some(q=>q.name.toLowerCase()===name.toLowerCase()&&q.expires_on>=period.ends.slice(0,10))) conflicts.push(`qualification_required: ${name}`)
  const slots=await all(env,`SELECT s.* FROM gk_planning_slots s JOIN gk_work_orders w ON w.id=s.work_order_id WHERE s.work_order_id<>? AND w.status IN ${OPEN} AND s.starts<? AND s.ends>?`,work.id,period.ends,period.starts)
  if(slots.some(s=>s.member_id===member)) conflicts.push('person_double_booked')
  const tools=await all(env,'SELECT * FROM gk_planning_tools')
  const required=await all(env,'SELECT name FROM gk_work_tools WHERE work_order_id=?',work.id)
  const bom=work.asset_id ? await one(env,'SELECT id,tools FROM gk_bom_revisions WHERE asset_id=? ORDER BY number DESC LIMIT 1',work.asset_id) : null
  const reserved=await all(env,'SELECT * FROM gk_stock_reservations WHERE work_order_id=? AND released_at IS NULL',work.id)
  if(bom) {
    const asset=await one(env,'SELECT serial FROM gk_assets WHERE id=?',work.asset_id)
    const lines=await all(env,'SELECT * FROM gk_bom_lines WHERE revision_id=?',bom.id)
    for(const line of lines.filter(l=>fits(asset?.serial,l.serial_from,l.serial_to))) {
      const held=await one(env,`SELECT COALESCE(SUM(r.quantity_milli),0) AS n FROM gk_stock_reservations r WHERE r.work_order_id=? AND r.released_at IS NULL AND ${canonicalSql('r.requested_part_id')}=${canonicalSql('?')}`,work.id,line.part_id,line.part_id)
      if(held.n<line.quantity_milli) conflicts.push('parts_reservation_required')
    }
  }
  for(const part of new Set(reserved.map(r=>r.part_id))) {
    const stock=await one(env,`SELECT (SELECT COALESCE(SUM(quantity_milli),0) FROM gk_stock_moves WHERE part_id=p.id)-${RESERVED} AS available FROM gk_parts p WHERE p.id=?`,part)
    if(stock?.available<0) conflicts.push('reserved_part_shortage')
  }
  const requiredNames=[...required.map(r=>r.name),...String(bom?.tools??'').split('|').filter(Boolean)]
  for(const name of requiredNames) if(!tools.some(t=>t.name.toLowerCase()===name.toLowerCase()&&toolIds.includes(t.id))) conflicts.push(`tool_required: ${name}`)
  for(const id of toolIds) {
    const tool=tools.find(t=>t.id===id)
    if(!tool) {conflicts.push('tool_not_found');continue}
    if(tool.calibration_due<period.ends.slice(0,10)) conflicts.push(`tool_calibration_expired: ${tool.name}`)
    if(await one(env,`SELECT 1 FROM gk_planning_bookings b JOIN gk_planning_slots s ON s.work_order_id=b.work_order_id JOIN gk_work_orders w ON w.id=s.work_order_id WHERE b.tool_id=? AND b.work_order_id<>? AND w.status IN ${OPEN} AND s.starts<? AND s.ends>?`,id,work.id,period.ends,period.starts)) conflicts.push(`tool_double_booked: ${tool.name}`)
  }
  return conflicts
}

/** Preview and commit run the same checks; the global planning revision serializes resource writes. */
export async function planSlot(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor,'work.assign')
  const id=input.text('workOrder'), seen=input.integer('revision',{min:1})!, preview=input.flag('preview')
  const work=await one(env,`SELECT * FROM gk_work_orders WHERE id=? AND status IN ${OPEN}`,id)
  insist(work,'work_order_not_open',409)
  if(input.flag('remove')) {
    insist(!preview,'invalid_preview')
    await commit(env,[lock(env,seen),stmt(env,'DELETE FROM gk_planning_bookings WHERE work_order_id=?',id),stmt(env,'DELETE FROM gk_planning_slots WHERE work_order_id=?',id),bump(env)],{actor:actor.id,action:'planning.unschedule',subject:id})
    return {id}
  }
  insist(seen === await revision(env),'stale',409)
  const period=span(input), tools=[...new Set(input.list('tool'))], requestedShutdown=input.text('shutdown',{optional:true})
  const linked=await one(env,'SELECT shutdown_id FROM gk_work_shutdowns WHERE work_order_id=?',id)
  const shutdown=requestedShutdown==='none'?null:requestedShutdown||linked?.shutdown_id||null
  insist(tools.length<=20,'too_many_tools')
  insist(work.assignee_id,'work_unassigned',409)
  await assigneeFits(env,work.assignee_id,work.team_id)
  const auditSeq=(await one(env,'SELECT COALESCE(MAX(seq),0) AS n FROM gk_audit')).n
  const conflicts=dependencyConflicts(await workDependencies(env,id))
  if (shutdown && !fitsShutdown(period,await one(env,'SELECT starts,ends FROM gk_shutdown_windows WHERE id=?',shutdown))) {
    conflicts.push('outside_shutdown_window')
  }
  conflicts.push(...await constraints(env,work,period,work.assignee_id,tools))
  if(preview) return {id,...period,shutdown,conflicts,schedulable:!conflicts.length,revision:seen,pmDue:work.due_date,estimatedMinutes:minutesBetween(period.starts,period.ends)}
  insist(!conflicts.length,'planning_conflicts',409,{conflicts})
  await commit(env,[lock(env,seen),guard(env,'stale','(SELECT COALESCE(MAX(seq),0) FROM gk_audit)=?',auditSeq),guard(env,'stale',`EXISTS(SELECT 1 FROM gk_work_orders WHERE id=? AND version=? AND status IN ${OPEN})`,id,work.version),
    guard(env,'stale',"EXISTS(SELECT 1 FROM gk_members WHERE id=? AND status='active' AND role IN ('owner','lead','maintainer')) AND (? IS NULL OR EXISTS(SELECT 1 FROM gk_team_members WHERE team_id=? AND member_id=?))",work.assignee_id,work.team_id,work.team_id,work.assignee_id),
    shutdown ? stmt(env,`INSERT INTO gk_work_shutdowns(work_order_id,shutdown_id) VALUES(?,?)
      ON CONFLICT(work_order_id) DO UPDATE SET shutdown_id=excluded.shutdown_id`,id,shutdown)
      : stmt(env,'DELETE FROM gk_work_shutdowns WHERE work_order_id=?',id),
    stmt(env,'DELETE FROM gk_planning_bookings WHERE work_order_id=?',id),
    stmt(env,`INSERT INTO gk_planning_slots(work_order_id,member_id,starts,ends,shutdown_id) VALUES(?,?,?,?,?)
      ON CONFLICT(work_order_id) DO UPDATE SET member_id=excluded.member_id,starts=excluded.starts,ends=excluded.ends,shutdown_id=excluded.shutdown_id`,id,work.assignee_id,period.starts,period.ends,shutdown),
    ...tools.map(tool=>stmt(env,'INSERT INTO gk_planning_bookings(work_order_id,tool_id) VALUES(?,?)',id,tool)),bump(env)],
    {actor:actor.id,action:'planning.schedule',subject:id,detail:{...period,member:work.assignee_id,tools,pmDueUnchanged:work.due_date,...(shutdown||linked?{shutdown}:{})}})
  return {id}
}

/** Minutes of explicit availability, less its intersections with recorded absence. */
function capacity(windows: Row[], from: string, to: string) {
  const clip=(a: string,b: string)=>a<b?minutesBetween(a,b):0
  let available=0, unavailable=0
  for(const w of windows.filter(w=>w.kind==='available')) {
    const start=w.starts>from?w.starts:from,end=w.ends<to?w.ends:to
    available+=clip(start,end)
    for(const leave of windows.filter(w=>w.kind==='absent')) unavailable+=clip(leave.starts>start?leave.starts:start,leave.ends<end?leave.ends:end)
  }
  return {availableMinutes:available,unavailableMinutes:unavailable,capacityMinutes:available-unavailable}
}

export async function planningView(env: Bindings, actor: Actor, url: URL) {
  requireCapability(actor,'work.assign')
  const from=url.searchParams.get('from')||actor.today, days=url.searchParams.get('view')==='day'?1:7
  insist(isDate(from),'invalid_from')
  const seen=await revision(env)
  const end=addDays(from,days), start=`${from}T00:00`, finish=`${end}T00:00`
  const people=await all(env,"SELECT id,name FROM gk_members WHERE status='active' AND role IN ('owner','lead','maintainer') ORDER BY name")
  const windows=await all(env,'SELECT * FROM gk_planning_windows WHERE starts<? AND ends>? ORDER BY starts',finish,start)
  const tools=await all(env,'SELECT * FROM gk_planning_tools ORDER BY name')
  const qualifications=(await all(env,'SELECT * FROM gk_qualifications ORDER BY name,member_id')).map(q=>({
    member_id:q.member_id,name:q.name,expires_on:q.expires_on,recorded_at:q.recorded_at,
    provenance:QUALIFICATION_PROVENANCE,expired:q.expires_on<actor.today,
    ...(actor.role==='owner'?{reference:q.reference,record_id:q.record_id,recorded_by:q.recorded_by,remind_days:q.remind_days}:{})
  }))
  const retired=actor.role==='owner'?(await all(env,'SELECT r.*,m.name AS retired_by_name FROM gk_retired_resources r JOIN gk_members m ON m.id=r.retired_by ORDER BY r.retired_at,r.rowid')).map(r=>({...r,snapshot:JSON.parse(r.snapshot)})):[]
  const work=await all(env,`SELECT w.id,w.asset_id,w.number,w.title,w.assignee_id,w.team_id,w.trade,w.due_date,w.status,
    w.estimate_minutes,s.starts,s.ends,l.shutdown_id,r.qualifications FROM gk_work_orders w
    LEFT JOIN gk_planning_slots s ON s.work_order_id=w.id
    LEFT JOIN gk_work_shutdowns l ON l.work_order_id=w.id
    LEFT JOIN gk_work_requirements r ON r.work_order_id=w.id WHERE w.status IN ${OPEN} ORDER BY w.due_date,w.number`)
  const bookings=await all(env,'SELECT * FROM gk_planning_bookings')
  const dependencies=await workDependencies(env)
  const rows: Row[]=[]
  for(const w of work) {
    const toolIds=bookings.filter(b=>b.work_order_id===w.id).map(b=>b.tool_id)
    const own=dependencies.filter(d=>d.work_order_id===w.id)
    rows.push({...w,qualifications:JSON.parse(w.qualifications??'[]'),toolIds,plannedMinutes:w.starts?minutesBetween(w.starts,w.ends):0,
      dependencies:own,conflicts:[...dependencyConflicts(own),...(w.starts?await constraints(env,w,w,w.assignee_id,toolIds):[])],overdue:w.due_date<actor.today})
  }
  const selected=work.find(w=>w.id===url.searchParams.get('workOrder'))
  const shutdowns=await all(env,`SELECT id,label,starts,ends FROM gk_shutdown_windows s WHERE id=? OR (starts<? AND ends>?)
    OR EXISTS(SELECT 1 FROM gk_shutdown_moves m WHERE m.shutdown_id=s.id AND m.previous_starts<? AND m.previous_ends>?)
    ORDER BY starts,label`,selected?.shutdown_id??null,finish,start,finish,start)
  const shutdownMoves=await all<ShutdownMove>(env,`SELECT m.*,u.name AS moved_by_name FROM gk_shutdown_moves m JOIN gk_members u ON u.id=m.moved_by
    WHERE m.shutdown_id IN (SELECT value FROM json_each(?)) ORDER BY moved_at DESC,m.rowid DESC`,JSON.stringify(shutdowns.map(s=>s.id)))
  const shutdownHistory=await all<ShutdownBooking>(env,`SELECT h.*,w.number,w.title,u.name AS member FROM gk_shutdown_slot_history h
    JOIN gk_members u ON u.id=h.member_id JOIN gk_work_orders w ON w.id=h.work_order_id
    WHERE h.move_id IN (SELECT value FROM json_each(?)) ORDER BY w.number`,JSON.stringify(shutdownMoves.map(m=>m.id)))
  const predecessors=selected&&!selected.starts?await all(env,"SELECT id,number,title FROM gk_work_orders WHERE id<>? AND status NOT IN ('cancelled','merged') ORDER BY number DESC",selected.id):[]
  const receipts=selected&&!selected.starts?await all(env,`${receiptLines} ORDER BY p.number DESC,r.revision DESC,line.key`):[]
  const totals=people.map(person=>{
    const own=windows.filter(w=>w.member_id===person.id),limits=capacity(own,start,finish)
    const assigned=rows.filter(w=>w.assignee_id===person.id&&w.starts&&w.starts<finish&&w.ends>start).reduce((n,w)=>n+minutesBetween(w.starts<start?start:w.starts,w.ends>finish?finish:w.ends),0)
    return {...person,...limits,assignedMinutes:assigned}
  })
  const lower=zonedInstant(actor.zone,start), upper=zonedInstant(actor.zone,finish)
  const productive=await all(env,"SELECT e.person_id AS member,w.team_id,SUM((MIN(e.ended_at,?)-MAX(e.started_at,?))/60000.0) AS minutes FROM gk_labor_entries e JOIN gk_work_orders w ON w.id=e.work_order_id WHERE e.state='approved' AND e.category='wrench' AND e.started_at<? AND e.ended_at>? GROUP BY e.person_id,w.team_id",upper,lower,upper,lower)
  const legacy=await all(env,'SELECT recorded_by AS member,SUM(minutes) AS minutes FROM gk_time_entries WHERE worked_on>=? AND worked_on<? GROUP BY recorded_by',from,end)
  const teams=await all(env,'SELECT id,name FROM gk_teams ORDER BY name'), members=await all(env,'SELECT team_id,member_id FROM gk_team_members')
  const utilization=totals.map(p=>({...p,legacyRecordedMinutes:legacy.find(t=>t.member===p.id)?.minutes??0,productiveMinutes:productive.filter(t=>t.member===p.id).reduce((n,t)=>n+t.minutes,0),assignedRatio:p.capacityMinutes?p.assignedMinutes/p.capacityMinutes:null}))
  const aggregate=(group: typeof utilization)=>({availableMinutes:group.reduce((n,p)=>n+p.availableMinutes,0),unavailableMinutes:group.reduce((n,p)=>n+p.unavailableMinutes,0),capacityMinutes:group.reduce((n,p)=>n+p.capacityMinutes,0),assignedMinutes:group.reduce((n,p)=>n+p.assignedMinutes,0),productiveMinutes:group.reduce((n,p)=>n+p.productiveMinutes,0)})
  return {revision:seen,from,end,days,people,windows,tools,qualifications,retired,work:rows,shutdowns,predecessors,receipts,
    shutdownMoves:shutdownMoves.map(m=>({...m,bookings:shutdownHistory.filter(h=>h.move_id===m.id).map(h=>({...h,tools:JSON.parse(h.tools) as string[]}))})),
    utilization,site:aggregate(utilization),teams:teams.map(t=>({...t,...aggregate(utilization.filter(p=>members.some(m=>m.team_id===t.id&&m.member_id===p.id))),assignedMinutes:rows.filter(w=>w.team_id===t.id&&w.starts&&w.starts<finish&&w.ends>start).reduce((n,w)=>n+minutesBetween(w.starts<start?start:w.starts,w.ends>finish?finish:w.ends),0),productiveMinutes:productive.filter(p=>p.team_id===t.id).reduce((n,p)=>n+p.minutes,0)}))}
}
