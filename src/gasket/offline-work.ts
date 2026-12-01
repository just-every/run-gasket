import type { Bindings } from '../auth.server'
import { can, humanSessionSql, type Actor } from './actor'
import { all, commit, guard, insist, newId, one, sha256Hex, stmt } from './core'
import { Input } from './input'
import { deviceCookie, deviceProof } from './offline-device-cookie'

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
  { actor: actor.id, action: 'offline.device.revoke', subject: id })
  return { id }
}

export async function enrollOfflineDevice(env: Bindings, actor: Actor, request: Request) {
  insist(canUseDevices(actor), 'forbidden', 403)
  const input = await Input.from(request)
  input.only(['name'])
  const name = input.text('name', { max: 80 })
  const existing = await one<{ id: string; proof_hash: string; revoked_at: number | null }>(env,
    'SELECT id,proof_hash,revoked_at FROM gk_offline_devices WHERE session_id=? AND member_id=?', actor.sessionId, actor.id)
  const headers = new Headers({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  if (existing) {
    insist(existing.revoked_at === null && existing.proof_hash === await sha256Hex(deviceProof(request)), 'offline_device_unavailable', 403)
    return Response.json({ id: existing.id }, { headers })
  }
  const id = newId(), proof = `${newId()}${newId()}`, session = humanSessionSql(actor)
  await commit(env, [guard(env, 'access_ended', session.sql, ...session.params),
    guard(env, 'offline_device_already_enrolled', 'NOT EXISTS(SELECT 1 FROM gk_offline_devices WHERE session_id=?)', actor.sessionId),
    stmt(env, 'INSERT INTO gk_offline_devices (id,member_id,session_id,name,proof_hash,enrolled_at) VALUES (?,?,?,?,?,?)',
      id, actor.id, actor.sessionId, name, await sha256Hex(proof), Date.now())],
  { actor: actor.id, action: 'offline.device.enroll', subject: id })
  headers.set('Set-Cookie', deviceCookie(new URL(request.url), proof))
  return Response.json({ id }, { headers })
}
