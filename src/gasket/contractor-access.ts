// The public contractor door authenticates only one repair. It never creates an operator session.
import { operatorAuth, type Bindings } from '../auth.server'
import { localDevelopment, operatorMail } from '../mail.server.mjs'
import type { Actor } from './actor'
import { repairAuthority, repairByWork } from './contractor-repairs'
import { commit, guard, insist, newId, now, one, sha256Hex, stmt, type Row } from './core'
import { isLocalTime, localNow, zonedInstant } from './dates'
import type { Input } from './input'
import { laborMoney } from './labor-records'
import { sanitiseRequestPhoto } from './request-photos'
import { esc } from './ui/html'

export const contractorPath = (id: string) => `/contractor-repairs/${id}`
export const localContractorDelivery = (env: Bindings) => localDevelopment(env) || env.RER_DEMO === '1'
// A closed internal order can still have external evidence and billing outstanding.
export const allowContractorGrant = (repair: Row) => ['approved', 'returned'].includes(repair.state)
  && repair.work_status !== 'cancelled'
  && repair.access_ends > now()
const encoder = new TextEncoder()
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
const credential = /^[a-f0-9]{64}$/

async function accessKey(env: Bindings, usage: KeyUsage) {
  return crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, [usage])
}

const grantIdentity = (repair: string, grant: string, expires: number) =>
  encoder.encode(JSON.stringify(['gasket-contractor-repair-v1', repair, grant, expires]))

async function accessLink(env: Bindings, repair: string, grant: string, expires: number) {
  const proof = hex(new Uint8Array(await crypto.subtle.sign('HMAC', await accessKey(env, 'sign'), grantIdentity(repair, grant, expires))))
  return `${env.AUTH_ORIGIN}${contractorPath(repair)}/enter?proof=${proof}`
}

export async function localContractorLink(env: Bindings, actor: Actor, repair: Row) {
  if (!localContractorDelivery(env) || !allowContractorGrant(repair) || repair.delivery !== 'local'
    || repair.issued_by !== actor.id || repair.redeemed || repair.expires_at <= now()) return null
  return accessLink(env, repair.id, repair.grant_id, repair.expires_at)
}

export async function grantContractorAccess(env: Bindings, actor: Actor, input: Input) {
  const authority = repairAuthority(env, actor, 'work.assign')
  const work = input.text('workOrder', { max: 100 }), repair = await repairByWork(env, work)
  insist(repair, 'external_repair_not_found', 404)
  insist(allowContractorGrant(repair), 'contractor_access_unavailable', 409)
  const prior = input.text('priorGrant', { max: 100, optional: true }) || null
  insist(input.integer('revision', { min: 1 }) === repair.revision && prior === repair.grant_id, 'stale', 409)
  const wall = input.text('grantExpires', { max: 16 })
  insist(isLocalTime(wall), 'invalid_grant_expiry')
  const expires = zonedInstant(actor.zone, wall), instant = now(), id = newId()
  insist(localNow(actor.zone, expires) === wall && expires > Math.max(repair.access_starts, instant)
    && expires <= Math.min(repair.access_ends, repair.qualification_until, repair.insurance_until), 'invalid_grant_expiry')
  const local = localContractorDelivery(env)
  const sender = local ? null : operatorMail(env)
  const from = env.MAIL_FROM
  insist(local || (env.MAIL_PROVIDER !== 'none' && sender && from), 'mail_not_configured', 409)
  await commit(env, [authority,
    guard(env, 'stale', `EXISTS(SELECT 1 FROM gk_contractor_repairs r JOIN gk_work_orders w ON w.id=r.work_order_id
      JOIN gk_assets a ON a.id=w.asset_id JOIN gk_suppliers s ON s.id=r.supplier_id
      WHERE r.id=? AND r.revision=? AND r.state IN ('approved','returned') AND w.status<>'cancelled'
      AND a.retired_at IS NULL AND s.active=1 AND lower(s.email)=r.recipient)
      AND (SELECT id FROM gk_contractor_repair_grants WHERE repair_id=?) IS ?`, repair.id, repair.revision, repair.id, repair.grant_id),
    guard(env, 'contractor_recipient_is_member', 'NOT EXISTS(SELECT 1 FROM gk_members WHERE lower(email)=?)', repair.recipient),
    stmt(env, `INSERT INTO gk_contractor_repair_grants(repair_id,id,expires_at,issued_by,issued_at,delivery) VALUES(?,?,?,?,?,?)
      ON CONFLICT(repair_id) DO UPDATE SET id=excluded.id,expires_at=excluded.expires_at,issued_by=excluded.issued_by,
      issued_at=excluded.issued_at,delivery=excluded.delivery,session_hash=NULL`,
    repair.id, id, expires, actor.id, instant, local ? 'local' : 'pending'),
  ], { actor: actor.id, action: 'contractor.grant', subject: work, detail: { repair: repair.id, grant: id, expires } })
  if (local) return { id: repair.id, grant: id, delivery: 'local', expires }
  let delivery: 'pending' | 'sent' | 'failed' = 'pending'
  try {
    const link = await accessLink(env, repair.id, id, expires)
    const text = `Use this one-time link for the approved external repair (quote ${repair.quote_reference}). Open it in the browser you will use to submit your work.\n\n${link}`
    const result = await sender!.send({ deliveryId: id, from: from!, to: [repair.recipient], subject: 'Gasket external repair access',
      text, html: `<p>${esc(text.split('\n')[0])}</p><p><a href="${esc(link)}">Open repair</a></p>`, headers: {} })
    if (result.status === 'accepted') delivery = 'sent'
    if (result.status === 'rejected' || result.status === 'rate_limited') delivery = 'failed'
  } catch { /* The provider may have received the message, so keep delivery unconfirmed. */ }
  await commit(env, [
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM gk_contractor_repair_grants WHERE repair_id=? AND id=?)', repair.id, id),
    stmt(env, 'UPDATE gk_contractor_repair_grants SET delivery=? WHERE repair_id=? AND id=?', delivery, repair.id, id),
  ], { actor: actor.id, action: 'contractor.delivery', subject: work, detail: { repair: repair.id, grant: id, delivery } })
  return { id: repair.id, grant: id, delivery, expires }
}

const available = `FROM gk_contractor_repair_grants g JOIN gk_contractor_repairs r ON r.id=g.repair_id
  JOIN gk_work_orders w ON w.id=r.work_order_id JOIN gk_assets a ON a.id=w.asset_id JOIN gk_suppliers s ON s.id=r.supplier_id
  WHERE r.id=? AND g.delivery IN ('sent','local') AND r.access_starts<=? AND g.expires_at>?
    AND r.access_ends>? AND r.qualification_until>? AND r.insurance_until>?
    AND r.state IN ('approved','returned','submitted') AND w.status<>'cancelled'
    AND a.retired_at IS NULL AND s.active=1 AND lower(s.email)=r.recipient
    AND EXISTS(SELECT 1 FROM gk_sites WHERE id='primary' AND state='active')
    AND NOT EXISTS(SELECT 1 FROM gk_members m WHERE lower(m.email)=r.recipient)`
const accessParams = (repair: string) => {
  const instant = now()
  return [repair, instant, instant, instant, instant, instant] as const
}
const cookieName = 'gasket-contractor-repair'

export async function checkContractorLink(env: Bindings, repair: string, proof: string) {
  insist(credential.test(proof), 'contractor_access_denied', 403)
  const grant = await one(env, `SELECT g.id,g.expires_at ${available} AND g.session_hash IS NULL`, ...accessParams(repair))
  insist(grant, 'contractor_access_denied', 403)
  const signature = Uint8Array.from(proof.match(/../g)!, byte => parseInt(byte, 16))
  insist(await crypto.subtle.verify('HMAC', await accessKey(env, 'verify'), signature, grantIdentity(repair, grant.id, grant.expires_at)),
    'contractor_access_denied', 403)
  return grant
}

export async function enterContractorRepair(env: Bindings, repair: string, proof: string) {
  const grant = await checkContractorLink(env, repair, proof)
  const session = hex(crypto.getRandomValues(new Uint8Array(32)))
  await commit(env, [
    guard(env, 'stale', `EXISTS(SELECT 1 ${available} AND g.id=? AND g.session_hash IS NULL)`, ...accessParams(repair), grant.id),
    stmt(env, 'UPDATE gk_contractor_repair_grants SET session_hash=? WHERE repair_id=? AND id=?', await sha256Hex(session), repair, grant.id),
  ], { actor: `contractor:${grant.id}`, action: 'contractor.enter', subject: repair, detail: { repair } })
  const maxAge = Math.max(0, Math.ceil((grant.expires_at - now()) / 1000))
  return `${cookieName}=${session}; HttpOnly; SameSite=Strict; Path=${contractorPath(repair)}; Max-Age=${maxAge}${env.AUTH_ORIGIN.startsWith('https:') ? '; Secure' : ''}`
}

export async function contractorSession(env: Bindings, request: Request, repair: string) {
  const session = request.headers.get('cookie')?.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith(cookieName + '='))?.slice(cookieName.length + 1) ?? ''
  insist(credential.test(session), 'contractor_access_denied', 403)
  const hash = await sha256Hex(session)
  const job = await one(env, `SELECT r.id,r.work_order_id,r.contractor,r.quote_reference,r.quoted_cents,r.scope,r.terms,
    r.access_starts,r.access_ends,r.state,r.revision,r.return_reason,w.number AS work_number,g.id AS grant_id,g.expires_at
    ${available} AND g.session_hash=?`, ...accessParams(repair), hash)
  insist(job, 'contractor_access_denied', 403)
  return { job, hash }
}

export async function submitContractorRepair(env: Bindings, session: Awaited<ReturnType<typeof contractorSession>>, input: Input, request: Request) {
  const { job, hash } = session
  const revision = input.integer('revision', { min: 1 })!
  insist(['approved', 'returned'].includes(job.state) && job.revision === revision, 'stale', 409)
  const evidence = input.text('evidence', { max: 4000, optional: true })
  const minutes = input.integer('minutes', { min: 0, max: 1_000_000, optional: true })
  const materials = input.text('materials', { max: 2000, optional: true })
  const reference = input.text('reference', { max: 100, optional: true })
  const cents = input.has('amount') ? laborMoney(input) : null
  insist(cents === null || cents > 0, 'invalid_amount')
  const upload = await input.file('photo', { optional: true, maxBytes: 1_500_000 })
  const photo = upload && sanitiseRequestPhoto(upload.bytes)
  const sha256 = photo ? await sha256Hex(photo.bytes) : null
  const operator = (await operatorAuth(env).getSession(request))?.operator
  const member = operator && await one(env, 'SELECT id FROM gk_members WHERE operator_id=?', operator.id)
  const id = newId()
  await commit(env, [
    guard(env, 'stale', `EXISTS(SELECT 1 ${available} AND g.id=? AND g.session_hash=? AND r.revision=? AND r.state IN ('approved','returned'))`,
      ...accessParams(job.id), job.grant_id, hash, revision),
    stmt(env, `INSERT INTO gk_contractor_repair_submissions(id,repair_id,revision,grant_id,submitted_at,submitting_member,evidence,minutes,materials,reference,cents,
      filename,media_type,sha256,bytes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, job.id, revision + 1, job.grant_id, now(), member?.id ?? null, evidence, minutes, materials, reference, cents,
    upload?.filename ?? null, photo?.mediaType ?? null, sha256, photo?.bytes ?? null),
    stmt(env, "UPDATE gk_contractor_repairs SET state='submitted',revision=revision+1,return_reason=NULL WHERE id=?", job.id),
  ], { actor: `contractor:${job.grant_id}`, action: 'contractor.submit', subject: job.work_order_id, detail: { repair: job.id, submission: id, revision: revision + 1 } })
  return { id, revision: revision + 1, state: 'submitted' }
}
