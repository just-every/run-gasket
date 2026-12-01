import type { Bindings } from '../auth.server'
import { can, humanSessionSql, type Actor } from './actor'
import { all, commit, GasketError, guard, insist, newId, one, sha256Hex, stmt } from './core'
import { Input } from './input'
import { deviceCookie, deviceProof, deviceBindingCookie } from './offline-device-cookie'
import type { ChecklistItem } from './steps'
import { OPEN, resultStatements, touch, workable } from './work'

export const OFFLINE_HOURS = 24
export const canUseDevices = (actor: Actor) => !actor.service && can(actor, 'work.do')

export async function offlineDevices(env: Bindings, actor: Actor) {
  insist(canUseDevices(actor), 'forbidden', 403)
  return all<{ id: string; name: string; member: string; enrolled_at: number; state: string; current: number }>(env, `
    SELECT d.id,d.name,m.name AS member,d.enrolled_at,d.session_id=? AS current,
      CASE WHEN d.revoked_at IS NOT NULL THEN 'Revoked'
        WHEN s.id IS NULL OR s.revoked_at IS NOT NULL OR s.expires_at<=? THEN 'Signed out or expired' ELSE 'Enrolled' END AS state
    FROM gk_offline_devices d JOIN gk_members m ON d.member_id=m.id LEFT JOIN oa_sessions s ON s.id=d.session_id
    WHERE (? OR d.member_id=?) ORDER BY d.enrolled_at DESC,d.id`, actor.sessionId, Date.now(), Number(actor.role === 'owner'), actor.id)
}

export async function revokeOfflineDevice(env: Bindings, actor: Actor, input: Input) {
  insist(canUseDevices(actor), 'forbidden', 403)
  input.only(['device', 'returnTo'])
  const id = input.text('device', { max: 36 })
  const device = await one<{ session_id: string; member_id: string; revoked_at: number | null }>(env,
    'SELECT session_id,member_id,revoked_at FROM gk_offline_devices WHERE id=? AND (? OR member_id=?)', id, Number(actor.role === 'owner'), actor.id)
  insist(device, 'offline_device_not_found', 404)
  if (device.revoked_at !== null) return { id }
  const session = humanSessionSql(actor), at = Date.now()
  await commit(env, [guard(env, 'access_ended', session.sql, ...session.params),
    guard(env, 'forbidden', `?=? OR EXISTS(SELECT 1 FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id
      WHERE m.id=? AND o.role='owner')`, device.member_id, actor.id, actor.id),
    guard(env, 'offline_device_revoked', 'EXISTS(SELECT 1 FROM gk_offline_devices WHERE id=? AND revoked_at IS NULL)', id),
    stmt(env, 'UPDATE gk_offline_devices SET revoked_at=? WHERE id=?', at, id),
    stmt(env, 'UPDATE oa_sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL', at, device.session_id)],
  { actor: actor.id, action: 'device.revoke', subject: device.member_id, detail: { device: id } })
  return { id }
}

export async function enrollOfflineDevice(env: Bindings, actor: Actor, request: Request) {
  insist(canUseDevices(actor), 'forbidden', 403)
  const input = await Input.from(request)
  input.only(['name'])
  const name = input.text('name', { max: 80 })
  const existing = await one<{ id: string }>(env,
    'SELECT id FROM gk_offline_devices WHERE session_id=? AND member_id=?', actor.sessionId, actor.id)
  const headers = new Headers({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  const id = existing?.id ?? newId()
  const proof = existing ? deviceProof(request) : `${newId()}${newId()}`
  const digest = await sha256Hex(proof)
  if (!existing) {
    const session = humanSessionSql(actor)
    await commit(env, [guard(env, 'access_ended', session.sql, ...session.params),
      guard(env, 'offline_device_already_enrolled', 'NOT EXISTS(SELECT 1 FROM gk_offline_devices WHERE session_id=?)', actor.sessionId),
      stmt(env, 'INSERT INTO gk_offline_devices (id,member_id,session_id,name,proof_hash,enrolled_at) VALUES (?,?,?,?,?,?)',
        id, actor.id, actor.sessionId, name, digest, Date.now())],
    { actor: actor.id, action: 'device.enroll', subject: actor.id, detail: { device: id } })
  }
  const device = await currentDevice(env, actor, digest)
  insist(device, 'offline_device_unavailable', 403)
  const maxAge = Math.ceil((device.session_expires_at - Date.now()) / 1000)
  insist(maxAge > 0, 'offline_device_unavailable', 403)
  const url = new URL(request.url)
  headers.append('Set-Cookie', deviceCookie(url, proof, maxAge))
  headers.append('Set-Cookie', deviceBindingCookie(url, id, maxAge))
  return Response.json({ id }, { headers })
}

type Device = { id: string; session_expires_at: number }
type Download = { work_order_id: string; work_version: number; expires_at: number; receipt_hash: string | null; accepted_version: number | null }
type ChecklistResult = { item: number; outcome: string; value: string | null; note: string | null }
const assignedWork = `(w.assignee_id=? OR EXISTS(
  SELECT 1 FROM gk_collaborators c WHERE c.work_order_id=w.id AND c.member_id=? AND c.removed_at IS NULL))`

function liveDevice(actor: Actor, proof: string) {
  const human = humanSessionSql(actor)
  return {
    sql: `FROM gk_offline_devices d JOIN oa_sessions s ON s.id=d.session_id
      JOIN gk_members m ON m.id=d.member_id JOIN oa_operators o ON o.id=m.operator_id
      WHERE d.member_id=? AND d.session_id=? AND d.proof_hash=? AND d.revoked_at IS NULL
      AND (o.role='owner' OR m.role IN ('lead','maintainer'))
      AND (s.kind!='oidc' OR EXISTS(SELECT 1 FROM oa_provider_sessions p JOIN oa_auth_settings a
        ON a.singleton=1 AND a.idp_sign_in=1 AND a.generation=p.generation WHERE p.session_id=s.id))
      AND ${human.sql}`,
    params: [actor.id, actor.sessionId, proof, ...human.params],
  }
}

function currentDevice(env: Bindings, actor: Actor, digest: string) {
  const live = liveDevice(actor, digest)
  return one<Device>(env, `SELECT d.id,s.expires_at AS session_expires_at ${live.sql}`, ...live.params)
}

async function offlineAuthority(env: Bindings, actor: Actor, request: Request) {
  insist(canUseDevices(actor), 'forbidden', 403)
  const proof = deviceProof(request)
  insist(/^[a-f0-9-]{72}$/.test(proof), 'offline_device_unavailable', 403)
  const digest = await sha256Hex(proof)
  const live = () => liveDevice(actor, digest)
  const lookup = () => currentDevice(env, actor, digest)
  const device = await lookup()
  insist(device, 'offline_device_unavailable', 403)
  return { device, lookup, live, fence: () => {
    const authority = live()
    return guard(env, 'offline_device_unavailable', `EXISTS(SELECT 1 ${authority.sql})`, ...authority.params)
  } }
}

export async function offlineDeviceStatus(env: Bindings, actor: Actor, request: Request) {
  const { device } = await offlineAuthority(env, actor, request)
  return { id: device.id }
}

export async function downloadOfflineWork(env: Bindings, actor: Actor, request: Request) {
  const { device, fence } = await offlineAuthority(env, actor, request)
  const input = await Input.from(request)
  input.only(['workOrder'])
  const order = await workable(env, actor, input)
  insist(order.checklist_revision_id, 'no_checklist', 409)
  const revision = await one<{ items_json: string; number: number; name: string }>(env, `SELECT r.items_json,r.number,c.name
    FROM gk_checklist_revisions r JOIN gk_checklists c ON r.checklist_id=c.id WHERE r.id=?`, order.checklist_revision_id)
  insist(revision, 'no_checklist', 409)
  const steps = JSON.parse(revision.items_json) as ChecklistItem[]
  const results = await all<ChecklistResult>(env,
    'SELECT item,outcome,value,note FROM gk_results WHERE work_order_id=? ORDER BY item', order.id)
  const id = newId(), downloadedAt = Date.now(), expiresAt = Math.min(device.session_expires_at, downloadedAt + OFFLINE_HOURS * 3_600_000)
  await commit(env, [fence(),
    guard(env, 'stale', `EXISTS(SELECT 1 FROM gk_work_orders w WHERE w.id=? AND w.version=? AND w.status IN ${OPEN} AND ${assignedWork})`,
      order.id, order.version, actor.id, actor.id),
    stmt(env, 'DELETE FROM gk_offline_downloads WHERE device_id=? AND expires_at<=?', device.id, downloadedAt),
    stmt(env, 'INSERT INTO gk_offline_downloads (id,device_id,work_order_id,work_version,expires_at) VALUES (?,?,?,?,?)', id, device.id, order.id, order.version, expiresAt)], [])
  return { id, device: device.id, downloadedAt, expiresAt, workOrder: order.id, version: order.version, number: order.number,
    title: order.title, description: order.description, checklist: revision.name, checklistRevision: revision.number, steps, results }
}

export async function syncOfflineWork(env: Bindings, actor: Actor, request: Request) {
  const { device, lookup, live, fence } = await offlineAuthority(env, actor, request)
  const input = await Input.from(request)
  input.only(['download', 'outcome', 'value', 'note', 'capturedAt', 'reviewedVersion', 'decisions'])
  const id = input.text('download', { max: 36 })
  const getDownload = () => one<Download>(env, `SELECT work_order_id,work_version,expires_at,receipt_hash,accepted_version
    FROM gk_offline_downloads WHERE id=? AND device_id=?`, id, device.id)
  const download = await getDownload()
  insist(download, 'offline_download_unavailable', 404)
  insist(download.expires_at > Date.now(), 'offline_download_expired', 409)
  const capturedAt = input.list('capturedAt', { keepEmpty: true })
  const edits = { outcome: input.list('outcome', { keepEmpty: true }), value: input.list('value', { keepEmpty: true }), note: input.list('note', { keepEmpty: true }), ...(capturedAt.some(Boolean) ? { capturedAt } : {}) }
  insist(Object.values(edits).every(values => values.length <= 60 && values.every(value => value.length <= 1000)), 'invalid_offline_edits')
  const reviewedVersion = input.integer('reviewedVersion', { optional: true, min: download.work_version + 1, max: 1_000_000 })
  const decisions = input.list('decisions', { keepEmpty: true })
  const resolution = reviewedVersion === null ? null : { reviewedVersion, decisions }
  if (resolution) {
    const queued = edits.outcome.map((outcome, item) => Boolean(outcome || edits.value[item]))
    insist(queued.some(Boolean) && decisions.length === queued.length &&
      Object.values(edits).every(values => values.length === queued.length) &&
      decisions.every((choice, item) => queued[item] ? choice === 'queued' || choice === 'server' : choice === ''),
      'invalid_offline_resolution')
  } else {
    insist(!input.present('decisions'), 'invalid_offline_resolution')
  }
  const digest = await sha256Hex(JSON.stringify(resolution ? { ...edits, ...resolution } : edits))
  const receipt = async (kept: Download) => {
    // Closed work can still acknowledge the original write, but only to its crew.
    const authority = live()
    insist(await one(env, `SELECT 1 FROM gk_work_orders w WHERE w.id=? AND ${assignedWork}
      AND EXISTS(SELECT 1 ${authority.sql})`, kept.work_order_id, actor.id, actor.id, ...authority.params), 'not_your_work', 403)
    insist(kept.receipt_hash === digest, 'offline_download_already_synced', 409)
    return { id: kept.work_order_id, version: kept.accepted_version }
  }
  if (download.receipt_hash) return receipt(download)

  const expected = reviewedVersion ?? download.work_version
  const target = Input.of({ workOrder: download.work_order_id })
  const keep = (values: string[]) => resolution ? values.map((value, item) => decisions[item] === 'queued' ? value : '') : values
  const workInput = Input.of({
    outcome: keep(edits.outcome), value: keep(edits.value), note: keep(edits.note),
    ...Object.fromEntries(keep(capturedAt).flatMap((value, item) => value ? [[`capturedAt-${item}`, value]] : [])),
  })
  try {
    const order = await workable(env, actor, target)
    insist(order.version === expected, 'stale', 409)
    const keepServer = resolution && !decisions.includes('queued')
    if (keepServer) {
      const revision = await one<{ count: number }>(env, 'SELECT json_array_length(items_json) AS count FROM gk_checklist_revisions WHERE id=?', order.checklist_revision_id)
      insist(revision?.count === decisions.length, 'invalid_offline_resolution')
    }
    const plan = keepServer ? null : await resultStatements(env, actor, workInput, order, { offline: true })
    const version = order.version + (plan ? 1 : 0)
    const audit = { door: 'sync', device: device.id, download: id, ...(resolution ? { resolution } : {}) }
    await commit(env, [fence(),
      guard(env, 'offline_download_unavailable', `EXISTS(SELECT 1 FROM gk_offline_downloads WHERE id=? AND device_id=? AND expires_at>? AND receipt_hash IS NULL)`, id, device.id, Date.now()),
      guard(env, 'stale', `EXISTS(SELECT 1 FROM gk_work_orders w WHERE w.id=? AND w.version=? AND w.status IN ${OPEN} AND ${assignedWork})`, order.id, expected, actor.id, actor.id),
      ...(plan ? [...touch(env, order), ...plan.statements] : []),
      stmt(env, 'UPDATE gk_offline_downloads SET receipt_hash=?,accepted_version=? WHERE id=?', digest, version, id)],
    plan ? plan.audits.map(event => event.action === 'workorder.results'
      ? { ...event, detail: { recorded: plan.recorded, statusChanged: order.status !== 'in_progress', ...audit } }
      : event) : { actor: actor.id, action: 'workorder.resolve', subject: order.id, detail: audit })
    return { id: order.id, version }
  } catch (error) {
    // Concurrent copies of the same upload converge on the receipt, after checking the device again.
    if (!(error instanceof GasketError) || error.status !== 409 || error.code === 'work_order_not_open') throw error
    insist(await lookup(), 'offline_device_unavailable', 403)
    const kept = await getDownload()
    insist(kept, 'offline_download_unavailable', 404)
    insist(kept.expires_at > Date.now(), 'offline_download_expired', 409)
    if (kept.receipt_hash) return receipt(kept)
    // Read answers and their version in one snapshot, only while the device
    // and the work assignment still authorize a comparison.
    const authority = live()
    const conflict = await one<{ version: number; results: string }>(env, `SELECT w.version,
      (SELECT json_group_array(json_object('item',r.item,'outcome',r.outcome,'value',r.value,'note',r.note))
        FROM gk_results r WHERE r.work_order_id=w.id) AS results
      FROM gk_work_orders w JOIN gk_offline_downloads x ON x.work_order_id=w.id
      WHERE x.id=? AND x.device_id=? AND x.expires_at>? AND x.receipt_hash IS NULL
        AND w.version>? AND w.status IN ${OPEN} AND ${assignedWork}
        AND EXISTS(SELECT 1 ${authority.sql})`,
    id, device.id, Date.now(), expected, actor.id, actor.id, ...authority.params)
    if (conflict) throw new GasketError('offline_checklist_conflict', 409, {
      version: conflict.version, results: JSON.parse(conflict.results) as ChecklistResult[],
    })
    if (error.code === 'stale') await workable(env, actor, target)
    throw error
  }
}
