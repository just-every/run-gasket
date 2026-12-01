import { createHash, timingSafeEqual } from 'node:crypto'
import type { Bindings } from '../auth.server'
import { capabilitySql, siteZone, type Actor } from './actor'
import { commit, GasketError, guard, insist, newId, now, one, stmt } from './core'
import { localNow, today } from './dates'
import type { Input } from './input'
import { readingStatements } from './meters'
import { meterNumber } from './quantity'
import { evaluateMeter } from './schedules'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const maxClockSkew = 30_000
const stillAuthorized = `EXISTS(SELECT 1 FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id
  WHERE m.id=g.configured_by AND m.status='active' AND o.status='active' AND o.role='owner')
  AND EXISTS(SELECT 1 FROM gk_sites WHERE id='primary' AND state='active')`

export async function configureOpcua(env: Bindings, actor: Actor, input: Input) {
  insist(actor.role === 'owner' && !actor.service, 'forbidden', 403)
  input.only(['meter', 'nodeId', 'certificateSha256', 'tokenSha256', 'staleAfterSeconds', 'returnTo'])
  const meterId = input.text('meter', { max: 100 })
  const nodeId = input.text('nodeId', { max: 500 })
  insist(/^(?:ns=\d+;)?(?:i=\d+|[sgb]=.+)$/.test(nodeId), 'invalid_nodeId')
  const certificate = input.text('certificateSha256', { max: 95 }).replace(/:/g, '').toLowerCase()
  const tokenDigest = input.text('tokenSha256', { max: 64 }).toLowerCase()
  insist(/^[a-f\d]{64}$/.test(certificate), 'invalid_certificateSha256')
  insist(/^[a-f\d]{64}$/.test(tokenDigest), 'invalid_tokenSha256')
  const staleAfter = input.integer('staleAfterSeconds', { min: 5, max: 86_400 })!
  const meter = await one(env, 'SELECT m.kind,m.asset_id,a.retired_at FROM gk_meters m JOIN gk_assets a ON a.id=m.asset_id WHERE m.id=?', meterId)
  insist(meter?.kind === 'gauge' && !meter.retired_at, 'opcua_requires_live_gauge', 409)
  const id = newId(), authority = capabilitySql(actor.sessionId, 'site.manage')
  await commit(env, [
    guard(env, 'access_ended', authority.sql, ...authority.params),
    guard(env, 'asset_retired', 'EXISTS(SELECT 1 FROM gk_assets WHERE id=? AND retired_at IS NULL)', meter.asset_id),
    guard(env, 'opcua_mapping_exists', 'NOT EXISTS(SELECT 1 FROM gk_opcua_mappings WHERE meter_id=?)', meterId),
    stmt(env, 'INSERT INTO gk_opcua_mappings (id,meter_id,node_id,certificate_sha256,token_sha256,stale_after_seconds,configured_by) VALUES (?,?,?,?,?,?,?)',
      id, meterId, nodeId, certificate, tokenDigest, staleAfter, actor.id),
  ], { actor: actor.id, action: 'opcua.map', subject: meter.asset_id, detail: { id, meter: meterId, nodeId, certificate, staleAfter } })
  return { id, meter: meterId }
}

export async function removeOpcua(env: Bindings, actor: Actor, input: Input) {
  insist(actor.role === 'owner' && !actor.service, 'forbidden', 403)
  input.only(['mapping', 'returnTo'])
  const id = input.text('mapping', { max: 100 })
  const mapping = await one(env, 'SELECT m.asset_id,g.meter_id FROM gk_opcua_mappings g JOIN gk_meters m ON m.id=g.meter_id WHERE g.id=?', id)
  insist(mapping, 'opcua_mapping_not_found', 404)
  const authority = capabilitySql(actor.sessionId, 'site.manage')
  await commit(env, [
    guard(env, 'access_ended', authority.sql, ...authority.params),
    guard(env, 'opcua_mapping_not_found', 'EXISTS(SELECT 1 FROM gk_opcua_mappings WHERE id=?)', id),
    stmt(env, 'DELETE FROM gk_opcua_mappings WHERE id=?', id),
  ], { actor: actor.id, action: 'opcua.remove', subject: mapping.asset_id, detail: { id, meter: mapping.meter_id } })
  return { id }
}

export async function opcuaView(env: Bindings, actor: Actor, meterId: string, retired: boolean) {
  const mapping = await one(env, `SELECT g.id,g.node_id,g.stale_after_seconds,g.last_source_at,g.last_value,g.last_quality,g.disconnected,
    (${stillAuthorized}) AS authorized,m.feed_window_hours
    FROM gk_opcua_mappings g JOIN gk_meters m ON m.id=g.meter_id WHERE g.meter_id=?`, meterId)
  if (!mapping) return null
  const ageLimit = Math.min(mapping.stale_after_seconds, mapping.feed_window_hours * 3600) * 1000
  const status = retired || !mapping.authorized || mapping.disconnected ? 'disconnected'
    : mapping.last_quality === 'suspect' ? 'unavailable'
    : mapping.last_source_at === null ? 'waiting'
    : now() - mapping.last_source_at > ageLimit ? 'stale' : 'fresh'
  return { id: actor.role === 'owner' && !actor.service ? mapping.id : undefined, nodeId: mapping.node_id,
    staleAfterSeconds: mapping.stale_after_seconds, sourceAt: mapping.last_source_at, status, value: status === 'fresh' ? mapping.last_value : null }
}

/** The gateway credential has exactly one door and one mapped meter. */
export async function receiveOpcua(env: Bindings, id: string, authorization: string | null, body: () => Promise<Input>) {
  const token = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]
  insist(token, 'gateway_authentication_required', 401)
  const mapping = await one(env, `SELECT g.*,m.id AS meter_id,m.asset_id,m.kind,m.unit,m.feed_window_hours
    FROM gk_opcua_mappings g JOIN gk_meters m ON m.id=g.meter_id JOIN gk_assets a ON a.id=m.asset_id
    WHERE g.id=? AND a.retired_at IS NULL AND ${stillAuthorized}`, id)
  insist(mapping && timingSafeEqual(Buffer.from(mapping.token_sha256, 'hex'), Buffer.from(sha256(token), 'hex')), 'gateway_authentication_required', 401)
  const input = await body()
  input.only(['nodeId', 'certificateSha256', 'kind', 'observedAt', 'sourceAt', 'sourceStatus', 'value'])
  insist(input.text('nodeId', { max: 500 }) === mapping.node_id
    && input.text('certificateSha256', { max: 64 }) === mapping.certificate_sha256, 'gateway_source_mismatch', 403)
  const kind = input.text('kind', { max: 20 })
  insist(kind === 'sample' || kind === 'disconnected', 'invalid_kind')
  const observedAt = input.integer('observedAt', { min: 1, max: now() + maxClockSkew })!
  const sourceAt = input.integer('sourceAt', { min: 1, max: 8_640_000_000_000_000, optional: true })
  const sourceStatus = input.integer('sourceStatus', { min: 0, max: 0xffffffff, optional: true })
  const value = input.has('value') ? meterNumber(input.text('value', { max: 30 })) : null
  const maxAgeMs = mapping.stale_after_seconds * 1000
  const usable = sourceAt !== null && sourceAt <= observedAt + maxClockSkew && sourceAt <= now() + maxClockSkew
  const quality = usable && sourceStatus !== null && (sourceStatus >>> 30) === 0 && value !== null ? 'good' : 'suspect'
  const update = kind === 'disconnected'
    ? stmt(env, `UPDATE gk_opcua_mappings AS g SET last_observed_at=?,disconnected=1
        WHERE id=? AND (last_observed_at IS NULL OR last_observed_at<?) AND ${stillAuthorized}`, observedAt, id, observedAt)
    : stmt(env, `UPDATE gk_opcua_mappings AS g SET last_observed_at=?,last_source_at=?,last_value=?,last_quality=?,disconnected=0
        WHERE id=? AND (last_observed_at IS NULL OR last_observed_at<?) AND ${stillAuthorized}`, observedAt, usable ? sourceAt : null, value, quality, id, observedAt)
  if (kind === 'disconnected' || !usable || value === null || sourceStatus === null) {
    await update.run()
    return { received: true }
  }

  const zone = await siteZone(env)
  const actor: Actor = { id: mapping.configured_by, role: 'owner', zone, today: today(zone), email: '', name: 'OPC UA gateway', sessionId: '' }
  const reading = 'opcua-' + sha256(JSON.stringify([id, sourceAt, sourceStatus, value]))
  const recorded = () => one<{ quality: string }>(env, 'SELECT quality FROM gk_readings WHERE id=?', reading)
  let recordedQuality = (await recorded())?.quality
  if (recordedQuality) {
    await update.run()
  } else {
    const takenOn = localNow(zone, sourceAt)
    const source = `OPC UA: ${mapping.node_id}`
    const kept = await readingStatements(env, actor, { ...mapping, id: mapping.meter_id }, value,
      { takenOn, workOrder: null, provenance: 'feed', source, quality, sensor: { id: reading, sourceAt, sourceStatus, maxAgeMs } })
    try {
      await commit(env, [
        guard(env, 'gateway_mapping_ended', `EXISTS(SELECT 1 FROM gk_opcua_mappings g JOIN gk_meters m ON m.id=g.meter_id
          JOIN gk_assets a ON a.id=m.asset_id WHERE g.id=? AND a.retired_at IS NULL AND ${stillAuthorized})`, id),
        guard(env, 'gateway_sample_kept', 'NOT EXISTS(SELECT 1 FROM gk_readings WHERE id=?)', reading),
        ...kept.statements, update,
      ], { actor: actor.id, action: 'meter.feed', subject: mapping.asset_id,
        detail: { meter: mapping.meter_id, reading, value, takenOn, source, sourceAt, sourceStatus, quality: kept.quality, gateway: id } })
      recordedQuality = kept.quality
    } catch (error) {
      if (!(error instanceof GasketError) || error.code !== 'gateway_sample_kept') throw error
      await update.run()
      recordedQuality = (await recorded())?.quality
    }
  }
  // Repeat evaluation on a delivery retry in case the reading committed before work issuance was interrupted.
  return { reading, created: recordedQuality === 'good' ? await evaluateMeter(env, actor, mapping.meter_id, reading) : [] }
}
