import type { Bindings } from '../auth.server'
import { localDevelopment, mailOffResult, operatorMail } from '../mail.server.mjs'
import { humanMemberSql, humanSessionSql, type Actor } from './actor'
import { all, commit, guard, insist, now, one, stmt } from './core'
import { localNow } from './dates'
import type { Input } from './input'
import { woDigits } from './quantity'
import { recordedWorkSql } from './work-contributors'

const SUBJECTS = {
  generated: ['Work order generated', 'Orden de trabajo generada'],
  assigned: ['Work order assigned', 'Orden de trabajo asignada'],
  reassigned: ['Work order reassigned', 'Orden de trabajo reasignada'],
  rescheduled: ['Work order rescheduled', 'Orden de trabajo reprogramada'],
  returned: ['Work order returned', 'Orden de trabajo devuelta'],
  review_ready: ['Work order ready for review', 'Orden de trabajo lista para revisión'],
} as const
type Event = keyof typeof SUBJECTS
export const workEmailEvents = (Object.keys(SUBJECTS) as Event[]).map(event => ({ event, label: SUBJECTS[event][0] }))

const assignee = "m.id = w.assignee_id AND (o.role = 'owner' OR m.role IN ('lead', 'maintainer'))"
const reviewer = `m.id IS NOT w.assignee_id AND (o.role = 'owner' OR m.role = 'supervisor')
  AND NOT ${recordedWorkSql('w.id', 'm.id')}`

function enqueue(env: Bindings, event: Event, version: string, where: string, ...params: unknown[]) {
  // Called inside the work change's batch. The unique key makes replays harmless.
  return stmt(env, `INSERT INTO gk_work_email_deliveries
    (id, work_order_id, work_version, event, recipient_id, created_at, available_at)
    SELECT lower(hex(randomblob(16))), w.id, ${version}, ?, m.id, ?, ?
    FROM gk_work_orders w JOIN gk_members m JOIN oa_operators o ON o.id = m.operator_id
    WHERE ${where} AND ${humanMemberSql('m')} AND (${event === 'review_ready' ? reviewer : assignee})
    ON CONFLICT(work_order_id, work_version, event, recipient_id) DO NOTHING`, event, now(), now(), ...params)
}

/** Run after the work insert or version change. */
export const enqueueWorkEmail = (env: Bindings, event: Event, workId: string) =>
  enqueue(env, event, 'w.version', 'w.id = ?', workId)

/** Run before a due date update to distinguish changed dates from no-op saves. */
export const enqueueRescheduledEmail = (env: Bindings, workId: string, due: string) =>
  enqueue(env, 'rescheduled', 'w.version + 1', 'w.id = ? AND w.due_date IS NOT ?', workId, due)

export const enqueueDeferredScheduleEmail = (env: Bindings, scheduleId: string, due: string) =>
  enqueue(env, 'rescheduled', 'w.version + 1', "w.schedule_id = ? AND w.status NOT IN ('closed', 'cancelled') AND w.due_date IS NOT ?", scheduleId, due)

interface Preferences {
  disabled_events: string
  quiet_start: string | null
  quiet_end: string | null
  revision: number
}

const preference = (env: Bindings, id: string) =>
  one<Preferences>(env, 'SELECT disabled_events, quiet_start, quiet_end, revision FROM gk_work_email_preferences WHERE member_id = ?', id)

function requireHuman(actor: Actor) {
  insist(actor.role !== 'agent' && !actor.service, 'forbidden', 403)
}

export async function saveWorkEmailPreferences(env: Bindings, actor: Actor, input: Input) {
  requireHuman(actor)
  input.only([...workEmailEvents.map(({ event }) => event), 'quietStart', 'quietEnd', 'returnTo'])
  const disabled = workEmailEvents.filter(({ event }) => !input.flag(event)).map(({ event }) => event)
  const quietStart = input.text('quietStart', { optional: true, max: 5 }) || null
  const quietEnd = input.text('quietEnd', { optional: true, max: 5 }) || null
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/
  insist((quietStart === null && quietEnd === null) ||
    (quietStart && quietEnd && quietStart !== quietEnd && clock.test(quietStart) && clock.test(quietEnd)), 'invalid_quiet_hours')
  const live = humanSessionSql(actor)
  await commit(env, [guard(env, 'access_ended', live.sql, ...live.params),
    stmt(env, `INSERT INTO gk_work_email_preferences (member_id, disabled_events, quiet_start, quiet_end) VALUES (?, ?, ?, ?)
      ON CONFLICT(member_id) DO UPDATE SET disabled_events = excluded.disabled_events, quiet_start = excluded.quiet_start,
      quiet_end = excluded.quiet_end, revision = gk_work_email_preferences.revision + 1`, actor.id, JSON.stringify(disabled), quietStart, quietEnd)],
  { actor: actor.id, action: 'workemail.preference', subject: actor.id, detail: { disabled, quietStart, quietEnd } })
  return { disabled, quietStart, quietEnd }
}

interface Delivery {
  id: string
  work_order_id: string
  work_version: number
  recipient_id: string
  event: Event
}

const WAITING = "state IN ('queued', 'deferred')"
const CRON_INTERVAL = 15 * 60_000

async function destination(env: Bindings, delivery: Delivery) {
  const eligibility = delivery.event === 'review_ready'
    ? `w.status = 'submitted' AND w.submitted_version = ? AND ${reviewer}`
    : `w.status NOT IN ('closed', 'cancelled') AND ${assignee}`
  return one<{ email: string; number: number; locale: string }>(env, `SELECT o.email, w.number,
    COALESCE((SELECT locale FROM gk_member_languages WHERE member_id = m.id),
      (SELECT locale FROM gk_language_settings WHERE singleton = 1)) AS locale
    FROM gk_work_orders w JOIN gk_members m ON m.id = ? JOIN oa_operators o ON o.id = m.operator_id
    WHERE w.id = ? AND ${humanMemberSql('m')} AND ${eligibility}`,
  delivery.recipient_id, delivery.work_order_id, ...(delivery.event === 'review_ready' ? [delivery.work_version - 1] : []))
}

function isQuiet(settings: Preferences | null, clock: string) {
  if (!settings?.quiet_start || !settings.quiet_end) return false
  const { quiet_start: start, quiet_end: end } = settings
  return start < end ? clock >= start && clock < end : clock >= start || clock < end
}

async function finish(env: Bindings, id: string, state: string, reason: string | null, provider?: string, receipt?: string | null) {
  await stmt(env, `UPDATE gk_work_email_deliveries SET state = ?, reason = ?, provider = ?,
    provider_message_id = ?, finished_at = ? WHERE id = ? AND state = 'unconfirmed'`,
  state, reason, provider ?? null, receipt ?? null, Date.now(), id).run()
}

async function dispatchWorkEmail(env: Bindings, delivery: Delivery, zone: string) {
  const settings = await preference(env, delivery.recipient_id)
  const revision = settings?.revision ?? 0
  const disabled = (JSON.parse(settings?.disabled_events ?? '[]') as Event[]).includes(delivery.event)
  // Cron may arrive late or spend time on other jobs before reaching this delivery.
  const at = Date.now()
  const quiet = !disabled && isQuiet(settings, localNow(zone, at).slice(11))
  const state = disabled ? 'suppressed' : quiet ? 'deferred' : 'unconfirmed'
  const reason = disabled ? 'event_disabled' : quiet ? 'quiet_hours' : 'submission_unconfirmed'
  const availableAt = quiet ? (Math.floor(at / CRON_INTERVAL) + 1) * CRON_INTERVAL : at
  // Claim before contacting the provider. A restart leaves a visible unconfirmed outcome
  // and never repeats a submission that may already have reached the provider.
  const claimed = await stmt(env, `UPDATE gk_work_email_deliveries SET state = ?, reason = ?, available_at = ?, finished_at = ?
    WHERE id = ? AND ${WAITING} AND available_at <= ?
    AND COALESCE((SELECT revision FROM gk_work_email_preferences WHERE member_id = recipient_id), 0) = ?`,
  state, reason, availableAt, disabled ? at : null, delivery.id, at, revision).run()
  if (!claimed.meta.changes || state !== 'unconfirmed') return

  const target = await destination(env, delivery)
  if (!target) {
    await finish(env, delivery.id, 'excluded', 'work_or_access_changed')
    return
  }
  if (env.MAIL_PROVIDER === 'none') {
    await finish(env, delivery.id, mailOffResult.status, mailOffResult.code, mailOffResult.provider)
    return
  }
  const from = env.MAIL_FROM || (localDevelopment(env) || env.RER_DEMO === '1' ? 'Gasket <local@example.test>' : '')
  let origin: URL | undefined
  try { origin = new URL(env.AUTH_ORIGIN) } catch { /* Missing installation origin. */ }
  if (!from || !origin || origin.origin !== env.AUTH_ORIGIN || !['https:', 'http:'].includes(origin.protocol)) {
    await finish(env, delivery.id, 'failed', 'mail_not_configured')
    return
  }
  let sender
  try { sender = operatorMail(env) } catch {
    await finish(env, delivery.id, 'failed', 'mail_not_configured')
    return
  }
  if (!sender) {
    await finish(env, delivery.id, 'failed', 'mail_not_configured')
    return
  }

  const spanish = target.locale === 'es-US'
  const subject = `${SUBJECTS[delivery.event][spanish ? 1 : 0]} · WO-${woDigits(target.number)}`
  const link = new URL(`/app/work/${encodeURIComponent(delivery.work_order_id)}`, origin).href
  const open = spanish ? 'Abrir la orden de trabajo' : 'Open the work order'
  let result
  try {
    result = await sender.send({ deliveryId: delivery.id, from, to: [target.email], subject,
      text: `${subject}\n\n${open}: ${link}`, html: `<p>${subject}</p><p><a href="${link}">${open}</a></p>`, headers: {} })
  } catch {
    await finish(env, delivery.id, 'uncertain', 'submission_unconfirmed')
    return
  }
  await finish(env, delivery.id, result.status, result.code ?? null, result.provider, result.providerMessageId)
}

export async function dispatchWorkEmails(env: Bindings, zone: string) {
  const queued = await all<Delivery>(env, `SELECT id, work_order_id, work_version, recipient_id, event FROM gk_work_email_deliveries
    WHERE ${WAITING} AND available_at <= ? ORDER BY available_at, created_at, id LIMIT 50`, Date.now())
  for (const delivery of queued) await dispatchWorkEmail(env, delivery, zone)
}

interface DeliveryView {
  id: string
  work: string
  number: number
  event: Event
  state: string
  reason: string | null
  provider: string | null
  createdAt: number
  finishedAt: number | null
}

export async function workEmailView(env: Bindings, actor: Actor) {
  requireHuman(actor)
  const settings = await preference(env, actor.id)
  const columns = `d.id, w.id AS work, w.number, d.event, d.state, d.reason, d.provider,
    d.created_at AS createdAt, d.finished_at AS finishedAt`
  const deliveries = await all<DeliveryView>(env, `SELECT ${columns}
    FROM gk_work_email_deliveries d JOIN gk_work_orders w ON w.id = d.work_order_id
    WHERE d.recipient_id = ? ORDER BY d.created_at DESC, d.rowid DESC LIMIT 50`, actor.id)
  const problems = actor.role === 'owner' ? await all<DeliveryView & { recipient: string }>(env, `SELECT ${columns}, m.name AS recipient
    FROM gk_work_email_deliveries d JOIN gk_work_orders w ON w.id = d.work_order_id JOIN gk_members m ON m.id = d.recipient_id
    WHERE d.state IN ('unconfirmed', 'uncertain', 'failed', 'rejected', 'rate_limited')
    ORDER BY d.created_at DESC, d.rowid DESC LIMIT 50`) : []
  return {
    preferences: { disabled: JSON.parse(settings?.disabled_events ?? '[]') as Event[],
      quietStart: settings?.quiet_start ?? null, quietEnd: settings?.quiet_end ?? null, timezone: actor.zone },
    deliveries, problems,
  }
}
