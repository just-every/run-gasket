// PM-003: where a calendar schedule may fall. Due dates are site-local
// calendar dates (YYYY-MM-DD), so a daylight-saving change never moves one.
// A schedule may allow only some months (1-12) and ISO weekdays (Monday 1 to
// Sunday 7), and by default the site's closures (holidays and shutdown
// windows, both ends inclusive) move it too. A due date on a day that is not
// allowed moves forward to the next allowed day, never earlier.
import type { Bindings } from '../auth.server'
import { requireCapability, type Actor } from './actor'
import { all, commit, insist, newId, now, one, stmt, type Row } from './core'
import { addDays, addMonths, isDate, today } from './dates'
import type { Input } from './input'

export interface Policy { months: number[] | null; weekdays: number[] | null; observeClosures: boolean }
export interface Closure { starts_on: string; ends_on: string }
export interface SiteClosure extends Closure { id: string; label: string; kind: string }
const SEARCH_DAYS = 3660

const numbers = (text: string | null) => text ? text.split(',').map(Number) : null
export const policyOf = (row: Row): Policy => ({ months: numbers(row.months), weekdays: numbers(row.weekdays), observeClosures: Boolean(row.observe_closures) })
export const isoWeekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7

/** Allowed months and weekdays from a form or JSON list; none (or all) means every one. */
export function policyFields(input: Input) {
  const read = (name: string, max: number) => {
    const values = [...new Set(input.list(name).flatMap(value => value.split(',')).map(value => value.trim()).filter(Boolean))]
    insist(values.every(value => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= max), `invalid_${name}`)
    const sorted = values.map(Number).toSorted((a, b) => a - b)
    return sorted.length && sorted.length < max ? sorted.join(',') : null
  }
  return { months: read('months', 12), weekdays: read('weekdays', 7), observeClosures: input.has('observeClosures') ? input.flag('observeClosures') : true }
}

export const closures = (env: Bindings) => all<SiteClosure>(env, 'SELECT * FROM gk_closures ORDER BY starts_on, id')

// Older schedules can still point to an approved calendar visit. Leave it
// intact for review, including when the site changes its closure dates.
export const CLOSED_OCCURRENCE = `(SELECT prior.id FROM gk_work_orders prior
  WHERE s.meter_id IS NULL AND s.calibration = 0 AND prior.occurrence = s.id || '@' || s.next_due_date
    AND prior.status = 'closed' ORDER BY prior.number DESC LIMIT 1)`

export function allowedOn(date: string, policy: Policy, closed: Closure[]) {
  if (policy.months && !policy.months.includes(Number(date.slice(5, 7)))) return false
  if (policy.weekdays && !policy.weekdays.includes(isoWeekday(date))) return false
  return !policy.observeClosures || !closed.some(row => row.starts_on <= date && date <= row.ends_on)
}

/** The first allowed day on or after `date`. */
export function nextAllowed(date: string, policy: Policy, closed: Closure[]) {
  for (let day = 0, at = date; day < SEARCH_DAYS; day++, at = addDays(at, 1)) if (allowedOn(at, policy, closed)) return at
  insist(false, 'no_allowed_day', 409)
  return date
}

export function stepCalendar(date: string, schedule: Row, periods = 1) {
  const next = schedule.every_months
    ? addMonths(date, periods * schedule.every_months, schedule.cadence === 'completion' ? undefined : schedule.month_day)
    : addDays(date, periods * schedule.every_days)
  insist(next > date && isDate(next), 'no_allowed_day', 409)
  return next
}

/** One approval settles one calendar occurrence. A late review cannot skip
 * the next fixed date, and several planned dates placed on the same allowed
 * day are one occurrence. Keep the nominal anchor for the following step. */
export function nextCalendar(schedule: Row, closed: Closure[], approvedOn: string) {
  const policy = policyOf(schedule)
  const from = schedule.cadence === 'completion' ? approvedOn : schedule.nominal_date
  // A deferral or an early approval can cross a distinct, still owed visit.
  // Combined meter triggers and calibration keep their approval-day cutoff.
  const covered = (due: string) => schedule.meter_id || schedule.calibration ? due <= approvedOn
    : due === schedule.next_due_date || schedule.settled?.has(due)
  // Keep counting from the same anchor when skipping a covered day. A
  // February clamp alone must not turn a January 31 approval into March 28.
  let periods = 1
  let nominal = stepCalendar(from, schedule, periods)
  let due = nextAllowed(nominal, policy, closed)
  while (covered(due)) {
    // All nominal dates through this allowed day would land on it too.
    do { nominal = stepCalendar(from, schedule, ++periods) } while (nominal <= due)
    due = nextAllowed(nominal, policy, closed)
  }
  return { nominal_date: nominal, next_due_date: due }
}

/** Recover a calendar still pointing at closed work from its recorded
 * approval, even when that visit was approved early in a longer month. */
export function recoverCalendar(schedule: Row, closed: Closure[], zone: string) {
  const approvedOn = schedule.approved_at == null ? schedule.nominal_date : today(zone, schedule.approved_at)
  return nextCalendar(schedule, closed, approvedOn)
}

/** The first date is the actual promise, including issued or deferred work.
 * For completion cadence the preview assumes approval on each due day. */
export function upcoming(schedule: Row, closed: Closure[], count = 5) {
  const dates: string[] = []
  const settled = new Set<string>(schedule.settled)
  let point: Row = { ...schedule, settled }
  while (dates.length < count) {
    dates.push(point.next_due_date)
    settled.add(point.next_due_date)
    if (dates.length < count) point = { ...point, ...nextCalendar(point, closed, point.next_due_date) }
  }
  return dates
}

/** Calendar schedules with no open work that the calendar alone placed: re-placed when the closures change. */
async function replace(env: Bindings, before: Closure[], after: Closure[]) {
  const unissued = `NOT EXISTS(SELECT 1 FROM gk_work_orders w WHERE w.schedule_id = s.id AND w.status NOT IN ('closed', 'cancelled'))`
  const rows = await all(env, `SELECT * FROM gk_schedules s WHERE s.active = 1 AND s.observe_closures = 1
    AND s.nominal_date IS NOT NULL AND ${unissued} AND ${CLOSED_OCCURRENCE} IS NULL
    AND NOT EXISTS(SELECT 1 FROM gk_schedule_exceptions e WHERE e.schedule_id = s.id AND e.kind = 'defer'
      AND e.decision = 'approved' AND e.occurrence >= s.nominal_date AND e.until = s.next_due_date)`)
  const changes: D1PreparedStatement[] = []
  for (const row of rows) {
    const policy = policyOf(row)
    if (row.next_due_date !== nextAllowed(row.nominal_date, policy, before)) continue
    const due = nextAllowed(row.nominal_date, policy, after)
    if (due !== row.next_due_date) changes.push(stmt(env, `UPDATE gk_schedules AS s SET next_due_date = ?, revision = revision + 1
      WHERE id = ? AND revision = ? AND ${unissued}`, due, row.id, row.revision))
  }
  return changes
}

/** A holiday or shutdown window, both days inclusive. Due dates the calendar placed on it move to the next allowed day. */
export async function addClosure(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'register.manage')
  const kind = input.text('kind', { max: 20 }), label = input.text('label', { max: 120 })
  insist(kind === 'holiday' || kind === 'shutdown', 'invalid_kind')
  const startsOn = input.text('startsOn', { max: 10 }), endsOn = input.text('endsOn', { optional: true, max: 10 }) || startsOn
  insist(isDate(startsOn) && isDate(endsOn) && startsOn <= endsOn, 'invalid_dates')
  const before = await closures(env), id = newId()
  const after = [...before, { starts_on: startsOn, ends_on: endsOn }]
  await commit(env, [stmt(env, 'INSERT INTO gk_closures (id, kind, label, starts_on, ends_on, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, kind, label, startsOn, endsOn, actor.id, now()), ...await replace(env, before, after)],
    { actor: actor.id, action: 'closure.add', subject: id, detail: { kind, label, startsOn, endsOn } })
  return { id }
}

export async function removeClosure(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'register.manage')
  const closure = await one(env, 'SELECT * FROM gk_closures WHERE id = ?', input.text('closure', { max: 100 }))
  insist(closure, 'closure_not_found', 404)
  const before = await closures(env)
  await commit(env, [stmt(env, 'DELETE FROM gk_closures WHERE id = ?', closure.id), ...await replace(env, before, before.filter(row => row.id !== closure.id))],
    { actor: actor.id, action: 'closure.remove', subject: closure.id, detail: { kind: closure.kind, label: closure.label, startsOn: closure.starts_on, endsOn: closure.ends_on } })
  return { id: closure.id }
}
