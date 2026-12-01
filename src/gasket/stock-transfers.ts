import type { Bindings } from '../auth.server'
import { can, capabilitySql, requireCapability, type Actor, type Capability } from './actor'
import { all, commit, guard, insist, newId, now, one, stmt } from './core'
import { daysBetween, localNow } from './dates'
import type { Input } from './input'
import { canonicalPart, canonicalSql } from './part-identity'
import { fromMilli, toMilli } from './quantity'
import { portion } from './receipt-stock'
import { RESERVED_OF } from './reservations'
import { stockSources } from './stock-sources'

export const STOREROOMS = { main: 'Main storeroom', secondary: 'Secondary storeroom' } as const
type Room = keyof typeof STOREROOMS
type Step = 'approve' | 'dispatch' | 'receive' | 'loss'
type TransferStatus = 'requested' | 'approved' | 'in_transit' | 'closed'

const TRANSFER_CAPABILITY: Record<Step, Capability> = {
  approve: 'transfer.approve', dispatch: 'transfer.send', receive: 'transfer.receive', loss: 'site.manage',
}
const NEXT_STEPS: Record<TransferStatus, Step[]> = {
  requested: ['approve'], approved: ['dispatch'], in_transit: ['receive', 'loss'], closed: [],
}

type Transfer = {
  id: string; part_id: string; part_revision: number; sender_room: Room; receiver_room: Room; quantity_milli: number;
  requested_by: string; requested_at: number; requester: string; number: string; name: string; unit: string;
}
type TransferEvent = {
  seq: number; kind: Step; quantity_milli: number; value_cents: number; identity: string | null;
  reason: string | null; actor: string; actor_name: string; at: number;
}

const TRANSFERS = `SELECT t.id, p.id AS part_id, p.revision AS part_revision, t.sender_room, t.receiver_room, t.quantity_milli,
  t.requested_by, t.requested_at, r.name AS requester, p.number, p.name, p.unit,
  (SELECT json_group_array(json_object('seq', seq, 'kind', kind, 'quantity_milli', quantity_milli, 'value_cents', value_cents,
    'identity', identity, 'reason', reason, 'actor', actor, 'actor_name', actor_name, 'at', at))
    FROM (SELECT e.*, m.name AS actor_name FROM gk_stock_transfer_events e JOIN gk_members m ON m.id = e.actor
      WHERE e.transfer_id = t.id ORDER BY e.seq)) AS events
  FROM gk_stock_transfers t JOIN gk_parts p ON p.id = ${canonicalSql('t.part_id')}
  JOIN gk_members r ON r.id = t.requested_by`

function transferState<T extends Transfer & { events: string }>({ events: rawEvents, ...row }: T) {
  const events = JSON.parse(rawEvents) as TransferEvent[]
  const dispatched = events.find(event => event.kind === 'dispatch')
  const received = events.filter(event => event.kind === 'receive')
  const lost = events.filter(event => event.kind === 'loss')
  const sum = (list: TransferEvent[], field: 'quantity_milli' | 'value_cents') => list.reduce((total, event) => total + event[field], 0)
  const receivedMilli = sum(received, 'quantity_milli'), receivedCents = sum(received, 'value_cents')
  const lostMilli = sum(lost, 'quantity_milli'), lostCents = sum(lost, 'value_cents')
  const transitMilli = (dispatched?.quantity_milli ?? 0) - receivedMilli - lostMilli
  const transitCents = (dispatched?.value_cents ?? 0) - receivedCents - lostCents
  const status: TransferStatus = dispatched ? transitMilli ? 'in_transit' : 'closed' : events.length ? 'approved' : 'requested'
  return { ...row, events, status, dispatched, receivedMilli, receivedCents, lostMilli, lostCents, transitMilli, transitCents }
}

function transferAccess(actor: Actor, capability: Capability) {
  requireCapability(actor, capability)
  insist(!actor.service, 'forbidden', 403)
}

function separateDuties(transfer: { requested_by: string; events: TransferEvent[]; dispatched?: TransferEvent }, step: Step, member: string) {
  if (step === 'dispatch') return transfer.events.find(event => event.kind === 'approve')?.actor !== member
  return transfer.requested_by !== member && transfer.dispatched?.actor !== member
}

function transferAuthority(env: Bindings, actor: Actor, capability: Capability) {
  const authority = capabilitySql(actor.sessionId, capability)
  return guard(env, 'transfer_authority_changed', authority.sql, ...authority.params)
}

export async function requestTransfer(env: Bindings, actor: Actor, input: Input) {
  transferAccess(actor, 'transfer.send')
  const part = await canonicalPart(env, input.text('part', { max: 100 }))
  const sender = input.text('sender', { max: 20 }), receiver = input.text('receiver', { max: 20 })
  insist(Object.hasOwn(STOREROOMS, sender) && Object.hasOwn(STOREROOMS, receiver) && sender !== receiver, 'invalid_transfer_storerooms')
  const quantity = toMilli(input.text('quantity', { max: 20 })), id = newId()
  await commit(env, [
    transferAuthority(env, actor, 'transfer.send'),
    guard(env, 'site_not_configured', 'EXISTS(SELECT 1 FROM gk_site WHERE singleton = 1)'),
    stmt(env, `INSERT INTO gk_stock_transfers(id, part_id, sender_room, receiver_room, quantity_milli, requested_by, requested_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, id, part.id, sender, receiver, quantity, actor.id, now()),
  ], { actor: actor.id, action: 'transfer.request', subject: id, detail: { part: part.id, sender, receiver, quantity: fromMilli(quantity) } })
  return { id }
}

export async function advanceTransfer(env: Bindings, actor: Actor, input: Input, step: Step) {
  const capability = TRANSFER_CAPABILITY[step]
  transferAccess(actor, capability)
  const id = input.text('transfer', { max: 100 })
  const identity = step === 'receive' || step === 'loss' ? input.text('identity', { max: 100 }) : null
  const quantity = step === 'receive' || step === 'loss' ? toMilli(input.text('quantity', { max: 20 })) : 0
  const reason = step === 'loss' ? input.text('reason', { max: 300 }) : null
  if (step === 'loss') insist(input.flag('confirmed'), 'transfer_loss_confirmation_required')
  const row = await one<Transfer & { events: string }>(env, `${TRANSFERS} WHERE t.id = ?`, id)
  insist(row, 'transfer_not_found', 404)
  const transfer = transferState(row)
  insist(separateDuties(transfer, step, actor.id), 'transfer_independent_actor_required', 403)
  const replay = (event: Pick<TransferEvent, 'kind' | 'quantity_milli' | 'value_cents' | 'reason'>) => {
    insist(event.kind === step && event.quantity_milli === quantity && event.reason === reason, 'transfer_identity_conflict', 409)
    return { id, quantity: fromMilli(quantity), valueCents: event.value_cents, replayed: true }
  }
  const prior = identity && transfer.events.find(event => event.identity === identity)
  if (prior) return replay(prior)

  const last = transfer.events.at(-1)?.seq ?? 0
  const statements = [
    transferAuthority(env, actor, capability),
    guard(env, 'stale', '(SELECT COALESCE(MAX(seq), 0) FROM gk_stock_transfer_events WHERE transfer_id = ?) = ?', id, last),
    guard(env, 'stale', 'NOT EXISTS(SELECT 1 FROM gk_part_canonical WHERE part_id = ?)', row.part_id),
  ]
  const at = now()
  let moved = quantity, value = 0, moveId: string | null = null
  if (step === 'approve') {
    insist(transfer.status === 'requested', 'transfer_not_requested', 409)
  } else if (step === 'dispatch') {
    insist(transfer.status === 'approved', 'transfer_not_approved', 409)
    moved = row.quantity_milli
    const stock = (await one<{ quantity: number; value: number; seq: number; reserved: number }>(env, `SELECT
      COALESCE(SUM(CASE WHEN storeroom = ? THEN quantity_milli END), 0) AS quantity,
      COALESCE(SUM(CASE WHEN storeroom = ? THEN value_cents END), 0) AS value,
      COALESCE(MAX(seq), 0) AS seq, ${RESERVED_OF} AS reserved
      FROM gk_stock_moves WHERE part_id = ?`, row.sender_room, row.sender_room, row.part_id, row.part_id))!
    insist(stock.quantity >= moved, 'transfer_stock_unavailable', 409)
    if (row.sender_room === 'main') {
      insist(stock.quantity - stock.reserved >= moved, 'transfer_stock_reserved', 409)
      const sources = await stockSources(env, actor, row.part_id)
      insist(!sources.some(source => source.reconciliationRequired), 'source_reconciliation_required', 409)
      insist(stock.quantity - sources.reduce((sum, source) => sum + Math.max(0, source.on_hand_milli), 0) >= moved, 'transfer_stock_source_required', 409)
      statements.push(guard(env, 'stale', `? - ${RESERVED_OF} >= ?`, stock.quantity, row.part_id, moved))
    }
    insist(stock.value >= 0, 'transfer_stock_value_unreconciled', 409)
    value = portion(stock.value, moved, stock.quantity)
    // A merge can change the sending balance while keeping the latest movement sequence.
    statements.push(guard(env, 'stale', 'EXISTS(SELECT 1 FROM gk_parts WHERE id = ? AND revision = ?)', row.part_id, row.part_revision))
    statements.push(guard(env, 'stale', '(SELECT COALESCE(MAX(seq), 0) FROM gk_stock_moves WHERE part_id = ?) = ?', row.part_id, stock.seq))
    moveId = newId()
    statements.push(transferMove(env, moveId, row, actor, 'transfer_out', -moved, -value, row.sender_room, at))
  } else {
    insist(transfer.status === 'in_transit' && quantity <= transfer.transitMilli, 'transfer_quantity_unavailable', 409)
    value = portion(transfer.transitCents, quantity, transfer.transitMilli)
    if (step === 'receive') {
      moveId = newId()
      statements.push(transferMove(env, moveId, row, actor, 'transfer_in', quantity, value, row.receiver_room, at))
    }
  }
  statements.push(stmt(env, `INSERT INTO gk_stock_transfer_events(transfer_id, kind, quantity_milli, value_cents, identity, reason, actor, at, move_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, step, moved, value, identity, reason, actor.id, at, moveId))
  try {
    await commit(env, statements, { actor: actor.id, action: `transfer.${step}`, subject: id,
      detail: { part: row.part_id, sender: row.sender_room, receiver: row.receiver_room, quantity: fromMilli(moved), valueCents: value, reason } })
  } catch (error) {
    // A concurrent retry can win between the read and the batch.
    if (identity) {
      const existing = await one<TransferEvent>(env, 'SELECT kind, quantity_milli, value_cents, reason FROM gk_stock_transfer_events WHERE transfer_id = ? AND identity = ?', id, identity)
      if (existing) return replay(existing)
    }
    throw error
  }
  return { id, quantity: fromMilli(moved), valueCents: value, replayed: false }
}

function transferMove(env: Bindings, moveId: string, row: Transfer, actor: Actor, kind: 'transfer_out' | 'transfer_in', quantity: number, value: number, room: Room, at: number) {
  return stmt(env, `INSERT INTO gk_part_moves(id, part_id, kind, transfer_kind, storeroom, quantity_milli, value_cents, note, actor, at)
    VALUES (?, ?, 'opening', ?, ?, ?, ?, ?, ?, ?)`, moveId, row.part_id, kind, room, quantity, value,
    `Transfer ${row.id}: ${STOREROOMS[row.sender_room]} to ${STOREROOMS[row.receiver_room]}`, actor.id, at)
}

export async function transferReport(env: Bindings, actor: Actor, start: number, end: number) {
  const rows = await all<Transfer & { events: string; sender_stock: number; receiver_stock: number }>(env, `WITH transfers AS (${TRANSFERS})
    SELECT t.*,
      (SELECT COALESCE(SUM(quantity_milli), 0) FROM gk_stock_moves WHERE part_id = t.part_id AND storeroom = t.sender_room) AS sender_stock,
      (SELECT COALESCE(SUM(quantity_milli), 0) FROM gk_stock_moves WHERE part_id = t.part_id AND storeroom = t.receiver_room) AS receiver_stock
    FROM transfers t ORDER BY t.requested_at DESC, t.id`)
  const transfers = rows.map(transferState)
    .filter(row => row.status !== 'closed' || row.events.some(event => event.at >= start && event.at < end))
    .map(row => ({
      id: row.id, part: { id: row.part_id, number: row.number, name: row.name, unit: row.unit },
      sender: row.sender_room, receiver: row.receiver_room, requested: fromMilli(row.quantity_milli),
      senderOnHand: fromMilli(row.sender_stock), receiverOnHand: fromMilli(row.receiver_stock),
      requestedAt: row.requested_at, requester: row.requester, status: row.status,
      allowedSteps: NEXT_STEPS[row.status]
        .filter(step => !actor.service && can(actor, TRANSFER_CAPABILITY[step]) && separateDuties(row, step, actor.id)),
      ageDays: daysBetween(localNow(actor.zone, row.requested_at).slice(0, 10), actor.today),
      dispatched: fromMilli(row.dispatched?.quantity_milli ?? 0), dispatchedCents: row.dispatched?.value_cents ?? 0,
      received: fromMilli(row.receivedMilli), receivedCents: row.receivedCents,
      lost: fromMilli(row.lostMilli), varianceCents: row.lostCents,
      inTransit: fromMilli(row.transitMilli), inTransitCents: row.transitCents,
      events: row.events.map(event => ({ kind: event.kind, quantity: fromMilli(event.quantity_milli), valueCents: event.value_cents, reason: event.reason, by: event.actor_name, at: event.at })),
    }))
  return { rows: transfers, inTransitCents: transfers.reduce((sum, row) => sum + row.inTransitCents, 0) }
}
