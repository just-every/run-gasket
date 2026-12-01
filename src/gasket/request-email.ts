import { timingSafeEqual } from 'node:crypto'
import type { Bindings } from '../auth.server'
import { readStream } from '../modules/mail/src/inbound/bytes.mjs'
import { parseMime } from '../modules/mail/src/inbound/mime.mjs'
import { humanMemberSql, type Actor } from './actor'
import { all, commit, GasketError, guard, insist, newId, now, one, sha256Hex, stmt } from './core'
import { cleanFilename } from './input'
import { requestPhotoBytes, requestRecords, triager, type RequestField } from './requests'

const maxRawBytes = 4_500_000
const limits = { maxBodyBytes: 64_000, maxAttachments: 5, maxAttachmentBytes: 1_500_000, maxTotalAttachmentBytes: 3_000_000 }
const mailbox = /^[^\s@<>\x00-\x1f\x7f]+@[^\s@<>\x00-\x1f\x7f]+\.[^\s@<>\x00-\x1f\x7f]+$/
const rejectionReasons = {
  sender_not_authorized: { status: 403, text: 'Use a relay-verified address belonging to an active Gasket member at this site.' },
  asset_not_mapped: { status: 422, text: 'Use the exact tag of an active asset published on the email request portal.' },
  portal_unavailable: { status: 422, text: 'Open the configured email request portal and check that it has no required custom fields.' },
  invalid_message: { status: 422, text: 'Send a new email with a Message-ID, a subject of Asset: followed by the asset tag, and a plain-text fault description of at most 2,000 characters.' },
  invalid_photo: { status: 422, text: 'Attach only valid JPEG or PNG photos, up to five and at most 1.5 MB per photo and 3 MB total.' },
} as const
type Rejection = keyof typeof rejectionReasons
type Delivery = { reference: string; rejection: Rejection | null; number: number | null; erased_at: number | null; requester_id: string | null }

export function requestEmailAddress(env: Bindings, portalId = env.GASKET_INBOUND_PORTAL) {
  const address = env.GASKET_INBOUND_ADDRESS?.toLowerCase()
  if (portalId && portalId === env.GASKET_INBOUND_PORTAL && address && mailbox.test(address) && (env.GASKET_INBOUND_SECRET?.length ?? 0) >= 32) return address
}

const response = (body: unknown, status: number) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
function deliveryResponse(delivery: Delivery, memberId?: string, status = 200) {
  if (delivery.rejection) {
    const { status, text } = rejectionReasons[delivery.rejection]
    return response({ error: delivery.rejection, reference: delivery.reference, message: text }, status)
  }
  if (!memberId || (delivery.erased_at === null && delivery.requester_id !== memberId)) {
    return response({ error: 'sender_not_authorized' }, 403)
  }
  if (delivery.erased_at !== null) return response({ error: 'request_erased' }, 410)
  return response({ number: delivery.number }, status)
}

const findDelivery = (env: Bindings, key: string) => one<Delivery>(env, `SELECT e.reference,e.rejection,r.number,r.erased_at,r.requester_id
  FROM gk_request_email_deliveries e LEFT JOIN gk_requests r ON r.id=e.request_id WHERE e.delivery_key=?`, key)

async function rejectDelivery(env: Bindings, key: string, code: Rejection, memberId?: string) {
  const prior = await findDelivery(env, key)
  if (prior) return deliveryResponse(prior, memberId)
  const reference = newId()
  try {
    await commit(env, [stmt(env, 'INSERT INTO gk_request_email_deliveries(delivery_key,reference,rejection,received_at) VALUES(?,?,?,?)', key, reference, code, now())],
      { actor: 'mail-relay', action: 'request.email_rejected', subject: reference, detail: { code } })
  } catch (error) {
    const raced = await findDelivery(env, key)
    if (raced) return deliveryResponse(raced, memberId)
    throw error
  }
  return deliveryResponse({ reference, rejection: code, number: null, erased_at: null, requester_id: null })
}

export async function requestEmailResponse(request: Request, env: Bindings) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } })
  const address = requestEmailAddress(env)
  if (!address) return response({ error: 'email_intake_disabled' }, 404)
  const authorization = request.headers.get('authorization') ?? ''
  const expected = Buffer.from(`Bearer ${env.GASKET_INBOUND_SECRET}`), provided = Buffer.from(authorization)
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return response({ error: 'relay_unauthorized' }, 401)
  if (request.headers.get('x-gasket-envelope-to')?.toLowerCase() !== address) return response({ error: 'wrong_recipient' }, 422)
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'message/rfc822') return response({ error: 'unsupported_content_type' }, 415)
  if (!request.body) return response({ error: 'invalid_message' }, 422)

  let raw: Uint8Array
  try { raw = await readStream(request.body, maxRawBytes) }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'inbound_raw_limit') return response({ error: 'message_too_large' }, 413)
    throw error
  }
  const sender = request.headers.get('x-gasket-verified-sender')?.toLowerCase() ?? ''
  let mail: ReturnType<typeof parseMime> | undefined, parseRejection: Rejection = 'invalid_message'
  try { mail = parseMime(raw, limits, { to: address }) }
  catch (error) {
    if (!(error instanceof Error && 'code' in error)) throw error
    if (['inbound_attachment_count', 'inbound_attachment_limit', 'inbound_attachments_limit'].includes(String(error.code))) parseRejection = 'invalid_photo'
  }
  // Keep the original Message-ID private. Missing and malformed IDs deduplicate by wire bytes.
  const from = mail?.from.toLowerCase() ?? ''
  const identity = mail?.messageId ? ['message-id', mail.messageId] : ['raw', await sha256Hex(raw)]
  const key = await sha256Hex(JSON.stringify(['request-email', sender, from, ...identity]))
  if (!mail) return rejectDelivery(env, key, parseRejection)

  // An unauthorized delivery needs its own outcome so it can never disclose
  // or replace a receipt from when the sender had access.
  const rejectSender = async () => rejectDelivery(env, await sha256Hex(`request-email-unauthorized:${key}`), 'sender_not_authorized')
  const senderFilter = `o.email=? AND ${humanMemberSql('m')}`
  if (sender.length > 200 || !mailbox.test(sender) || from !== sender) return rejectSender()
  const member = await one<{ id: string }>(env, `SELECT m.id FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id WHERE ${senderFilter}`, sender)
  if (!member) return rejectSender()
  const prior = await findDelivery(env, key)
  if (prior) return deliveryResponse(prior, member.id)

  try {
    const assetTag = /^Asset:[ \t]*(.+)$/i.exec(mail.subject)?.[1].trim()
    const description = mail.text?.trim()
    insist(mail.messageId && !mail.inReplyTo && !mail.references.length && assetTag && assetTag.length <= 60 && description && description.length <= 2000, 'invalid_message')

    const portalId = env.GASKET_INBOUND_PORTAL!
    const portal = await one<{ enabled: number; revision: number; fields_json: string }>(env, 'SELECT enabled,revision,fields_json FROM gk_request_portals WHERE id=?', portalId)
    insist(portal?.enabled, 'portal_unavailable')
    const fields: RequestField[] = JSON.parse(portal.fields_json)
    insist(!fields.some(field => field.required), 'portal_unavailable')
    const target = await one(env, `SELECT t.id,t.kind,t.asset_id FROM gk_request_targets t JOIN gk_assets a ON a.id=t.asset_id
      WHERE t.portal_id=? AND t.kind='asset' AND t.retired_at IS NULL AND a.retired_at IS NULL AND a.tag=?
      ORDER BY t.created_at,t.id LIMIT 1`, portalId, assetTag)
    insist(target, 'asset_not_mapped')
    const files = await Promise.all(mail.attachments.map(part => requestPhotoBytes(cleanFilename(part.filename || 'photo'), part.content)))
    const id = newId()
    await commit(env, [
      guard(env, 'sender_not_authorized', `EXISTS(SELECT 1 FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id WHERE m.id=? AND ${senderFilter})`, member.id, sender),
      guard(env, 'portal_changed', 'EXISTS(SELECT 1 FROM gk_request_portals WHERE id=? AND revision=? AND enabled=1)', portalId, portal.revision),
      guard(env, 'asset_not_mapped', `EXISTS(SELECT 1 FROM gk_request_targets t JOIN gk_assets a ON a.id=t.asset_id
        WHERE t.id=? AND t.portal_id=? AND t.asset_id=? AND t.retired_at IS NULL AND a.retired_at IS NULL AND a.tag=?)`, target.id, portalId, target.asset_id, assetTag),
      ...requestRecords(env, { id, portalId, target, requester: member.id, description, urgency: 'normal', contact: sender, answers: {}, fields, keyHash: key, fingerprint: key, files }),
      stmt(env, 'INSERT INTO gk_request_email_deliveries(delivery_key,reference,request_id,received_at) VALUES(?,?,?,?)', key, newId(), id, now()),
    ], { actor: member.id, action: 'request.submit', subject: id, detail: { source: 'email', portal: portalId, target: target.id, contactVerified: true, files: files.map(f => ({ id: f.id, sha256: f.sha256 })) } })
  } catch (error) {
    if (error instanceof GasketError && error.code === 'sender_not_authorized') return rejectSender()
    const raced = await findDelivery(env, key)
    if (raced) return deliveryResponse(raced, member.id)
    if (error instanceof GasketError) {
      if (error.code === 'portal_changed') return response({ error: error.code }, 503)
      const code = error.code === 'invalid_filename' ? 'invalid_photo' : error.code
      if (Object.hasOwn(rejectionReasons, code)) return rejectDelivery(env, key, code as Rejection, member.id)
    }
    throw error
  }
  return deliveryResponse((await findDelivery(env, key))!, member.id, 201)
}

export async function rejectedRequestEmails(env: Bindings, actor: Actor) {
  triager(actor)
  const rows = await all<{ reference: string; rejection: Rejection; received_at: number }>(env, `SELECT reference,rejection,received_at FROM gk_request_email_deliveries
    WHERE rejection IS NOT NULL ORDER BY received_at DESC,reference LIMIT 25`)
  return rows.map(row => ({ ...row, message: rejectionReasons[row.rejection].text }))
}
