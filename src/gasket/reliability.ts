// REPORT-003: MTBF, MTTR and MTTA with their definitions, sample sizes,
// exclusions and unknown inputs, a failure-mode Pareto and repeat failures,
// each linked to its work. For leads, supervisors and the owner, over a period
// of site-local days (both ends included; the last 30 days by default), for the
// site or one asset.
// - A stop is downtime recorded on a work order (degraded operation, REPORT-002, is not one). Each is a planned stop or a
//   failure, with an optional failure mode, as recorded when the asset went
//   down; a lead corrects that by appending a classification with a reason, and
//   the latest one counts. Planned stops are left out of every measure.
// - Operating time is what an asset's hour meter (a counter in h, hr, hrs, hour
//   or hours; the first by name when there are several) counted between its
//   first and last good reading in the period. The rest of the period is
//   unknown coverage, shown in hours and never estimated.
// - MTBF: operating hours / failures that started inside that covered time.
//   MTTR: mean minutes from a failure's stop to back in service, over failures
//   that have ended. MTTA: mean minutes from a failure's stop to the first
//   acknowledgement of its work order (PLAN-002) at or after it. Whatever a
//   measure cannot use is counted and listed as excluded.
// Hours and minutes have one decimal and percentages one decimal, rounded half up.
import type { Bindings } from '../auth.server'
import { requireCapability, type Actor } from './actor'
import { activeCode } from './codes'
import { all, commit, insist, newId, now, one, stmt, type Row } from './core'
import { addDays, daysBetween, isDate, localNow, minutesBetween, zonedInstant } from './dates'
import type { Input } from './input'
import { meterState, vibrationReadings, type VibrationReading } from './meters'
import { compareMeter } from './quantity'
import { site } from './site'

export const HOUR_UNITS = ['h', 'hr', 'hrs', 'hour', 'hours']
const round1 = (value: number) => Math.round(value * 10) / 10
const percent = (part: number, whole: number) => whole ? Math.round(part / whole * 1000) / 10 : null
const mean = (values: number[]) => values.length ? round1(values.reduce((sum, value) => sum + value, 0) / values.length) : null

export const DEFINITIONS = [
  ['Failure', 'A stop (downtime recorded on a work order) that started in the period and is not classified as a planned stop. Its latest classification counts; planned stops are left out of every measure.'],
  ['Operating time', 'Run hours an asset\'s hour meter (a counter in hours) counted between its first and last good reading in the period. Time outside those readings is unknown coverage: shown, never estimated.'],
  ['MTBF', 'Operating hours divided by the failures that started inside the hour meter\'s covered time. Failures outside it, or on an asset with no hour meter, are excluded and counted.'],
  ['MTTR', 'Mean minutes from a failure\'s stop to back in service, over failures that have ended. Failures still down are excluded and counted.'],
  ['MTTA', 'Mean minutes from a failure\'s stop to the first acknowledgement of its work order at or after it. Failures not acknowledged since are excluded and counted.'],
  ['Failure Pareto', 'Failures by failure mode, most first, with each mode\'s share and the cumulative share; unclassified failures are their own row.'],
  ['Repeat failure', 'Two or more failures of one asset with the same failure mode in the period.'],
  ['Rounding', 'Hours, minutes and percentages have one decimal, rounded half up. Times are the site\'s own clock.'],
].map(([term, text]) => ({ term, text }))

/** The classification a stop is given: a planned stop, or a failure with an optional active failure mode code. */
export async function stopClass(env: Bindings, input: Input) {
  const planned = input.flag('planned')
  const key = input.text('failureMode', { optional: true, max: 40 })
  insist(!(planned && key), 'planned_stop_has_no_failure_mode')
  const code = key ? await activeCode(env, 'failure_mode', key) : null
  return { planned, failureMode: (code?.id as string | undefined) ?? null, key: key || null }
}

/** Stops matching `where` (on gk_downtime d) with their asset and work, every classification in order and the one that counts. */
/** A stop's work order, with who created it and through which door (FIELD-009). */
export const workRef = (stop: Row) => stop.work_order_id ? { id: stop.work_order_id as string, number: stop.number as number, title: stop.title as string, createdBy: (stop.created_by_name ?? null) as string | null, door: (stop.created_via ?? null) as string | null } : null

export async function classifiedStops(env: Bindings, where: string, ...params: unknown[]) {
  const stops = await all(env, `SELECT d.*, a.tag AS asset_tag, a.name AS asset_name, w.number, w.title, w.created_via, cm.name AS created_by_name, m.name AS recorded_by_name FROM gk_downtime d JOIN gk_assets a ON a.id = d.asset_id
    LEFT JOIN gk_work_orders w ON w.id = d.work_order_id LEFT JOIN gk_members cm ON cm.id = w.created_by LEFT JOIN gk_members m ON m.id = d.recorded_by WHERE ${where} ORDER BY d.started_on, d.id`, ...params)
  const corrections = await all(env, `SELECT c.*, m.name AS by FROM gk_downtime_classes c JOIN gk_downtime d ON d.id = c.downtime_id LEFT JOIN gk_members m ON m.id = c.recorded_by WHERE ${where} ORDER BY c.recorded_at, c.id`, ...params)
  const codes = new Map((await all(env, "SELECT id, key, label FROM gk_codes WHERE kind = 'failure_mode'")).map(code => [code.id, { key: code.key as string, label: code.label as string }]))
  const mode = (id: string | null) => id ? codes.get(id) ?? null : null
  return stops.map(stop => {
    const classifications = [{ planned: Boolean(stop.planned), failureMode: mode(stop.failure_mode), reason: stop.reason, by: stop.recorded_by_name ?? null, at: stop.recorded_at, original: true },
      ...corrections.filter(row => row.downtime_id === stop.id).map(row => ({ planned: Boolean(row.planned), failureMode: mode(row.failure_mode), reason: row.reason, by: row.by ?? null, at: row.recorded_at, original: false }))]
    const current = classifications.at(-1)!
    return { ...stop, planned: current.planned, failureMode: current.failureMode, reclassified: classifications.length > 1, classifications }
  })
}

interface VibrationWatch {
  meter: string
  name: string
  unit: string
  asset: string
  assetTag: string
  assetName: string
  source: string
  warning: string
  alarm: string
  maxGapMinutes: number
  feedWindowHours: number
  revision: number
  lead: string
  leadName: string
  leadActive: number
  proposal: string | null
  warnedOn: string | null
  manualRevision: string | null
  manualSection: string | null
}

const VIBRATION_WATCHES = `SELECT w.meter_id AS meter, m.name, m.unit, a.id AS asset, a.tag AS assetTag, a.name AS assetName,
  w.source, w.warning_value AS warning, w.alarm_value AS alarm, w.max_gap_minutes AS maxGapMinutes,
  m.feed_window_hours AS feedWindowHours, w.revision, w.lead_id AS lead, p.name AS leadName,
  (p.status='active' AND o.status='active' AND (o.role='owner' OR (p.role='lead' AND EXISTS(
    SELECT 1 FROM gk_site_memberships sm WHERE sm.member_id=p.id AND sm.site_id='primary' AND sm.status='active')))) AS leadActive,
  w.proposal_id AS proposal, w.warned_on AS warnedOn, w.manual_revision_id AS manualRevision, w.manual_section AS manualSection
  FROM gk_vibration_watches w JOIN gk_meters m ON m.id=w.meter_id JOIN gk_assets a ON a.id=m.asset_id
  JOIN gk_members p ON p.id=w.lead_id LEFT JOIN oa_operators o ON o.id=p.operator_id
  WHERE w.enabled=1 AND a.retired_at IS NULL`

export const vibrationWatch = (env: Bindings, meter: string) =>
  one<VibrationWatch>(env, `${VIBRATION_WATCHES} AND w.meter_id=?`, meter)

interface VibrationManual { id: string; title: string; revision: number; source: string; sha256: string; section: string }

export async function vibrationManual(env: Bindings, watch: VibrationWatch, day: string) {
  if (!watch.manualRevision) return null
  const row = await one<VibrationManual & { current: number }>(env, `SELECT r.id, d.title, r.revision, r.source, r.sha256, ? AS section,
    (r.revision=d.current_revision AND (d.expires_on IS NULL OR d.expires_on>?)) AS current
    FROM gk_document_revisions r JOIN gk_documents d ON d.id=r.document_id
    WHERE r.id=? AND d.asset_id=? AND d.kind='manual'`, watch.manualSection, day, watch.manualRevision, watch.asset)
  if (!row) return null
  const { current, ...reference } = row
  return { reference, current: Boolean(current) }
}

type VibrationStatus = 'insufficient_coverage' | 'below_warning' | 'no_rising_trend' | 'at_alarm' | 'early_warning'
interface VibrationTrend {
  status: VibrationStatus
  reason: string
  readings: VibrationReading[]
  recovery: VibrationReading | null
}

export async function vibrationTrend(env: Bindings, watch: VibrationWatch, clock: string): Promise<VibrationTrend> {
  const [latest, middle, first, previous] = await vibrationReadings(env, watch.meter, watch.source, clock)
  const readings = [first, middle, latest].filter((reading): reading is VibrationReading => Boolean(reading))
  const usable = (row: VibrationReading) => (row.quality === 'good' || row.correction !== null) && compareMeter(row.value, '0') >= 0
  let recovery: VibrationReading | null = null
  const result = (status: VibrationStatus, reason: string) => ({ status, reason, readings, recovery })
  if (!latest || minutesBetween(latest.takenOn, clock) > Math.min(watch.maxGapMinutes, watch.feedWindowHours * 60))
    return result('insufficient_coverage', 'No recent sample from the configured feed.')
  // An unambiguous recovery sample can end an episode even after a feed outage.
  if (latest.takenOn !== middle?.takenOn && usable(latest) && compareMeter(latest.value, watch.warning) < 0) recovery = latest
  if (!first || !middle) return result('insufficient_coverage', 'Three separate samples are required.')
  const gaps = [minutesBetween(first.takenOn, middle.takenOn), minutesBetween(middle.takenOn, latest.takenOn)]
  if (gaps.includes(0) || previous?.takenOn === first.takenOn)
    return result('insufficient_coverage', 'The feed supplied conflicting values at the same sample time.')
  if (gaps.some(gap => gap > watch.maxGapMinutes) || minutesBetween(first.takenOn, clock) > watch.feedWindowHours * 60)
    return result('insufficient_coverage', 'Samples are missing inside the required interval or have aged out of the feed window.')
  if (readings.some(row => !usable(row)))
    return result('insufficient_coverage', 'One or more samples are held for quality or have an invalid vibration value.')
  if (compareMeter(latest.value, watch.alarm) >= 0) return result('at_alarm', 'The latest sample has reached the configured alarm.')
  if (compareMeter(latest.value, watch.warning) < 0) return result('below_warning', 'The latest sample is below the warning band.')
  if (compareMeter(first.value, middle.value) >= 0 || compareMeter(middle.value, latest.value) >= 0)
    return result('no_rising_trend', 'The three latest samples do not rise consecutively.')
  return result('early_warning', 'Three fresh readings are rising in the warning band below the alarm.')
}

async function comparableRepairs(env: Bindings, asset: string, through: string) {
  const stops = await classifiedStops(env, `d.asset_id=? AND d.ended_on>=? AND d.ended_on<? AND d.degraded=0
    AND d.work_order_id IN (SELECT id FROM gk_work_orders WHERE asset_id=? AND kind='corrective' AND status='closed')`,
  asset, `${addDays(through.slice(0, 10), -365)}T00:00`, through, asset)
  const groups = new Map<string, { id: string; endedOn: string; work: NonNullable<ReturnType<typeof workRef>>; failureMode: string }[]>()
  for (const stop of stops.toReversed()) {
    const work = workRef(stop)
    if (stop.planned || !stop.failureMode || !work) continue
    const repairs = groups.get(stop.failureMode.key) ?? []
    if (!repairs.some(repair => repair.work.id === work.id))
      repairs.push({ id: stop.id, endedOn: stop.ended_on, work, failureMode: stop.failureMode.label })
    if (repairs.length === 2) return repairs
    groups.set(stop.failureMode.key, repairs)
  }
  return []
}

export async function vibrationEvidence(env: Bindings, watch: VibrationWatch, readings: VibrationReading[], manual: VibrationManual | null) {
  return {
    meter: watch.meter, meterName: watch.name, asset: watch.asset, unit: watch.unit, source: watch.source,
    warning: watch.warning, alarm: watch.alarm, maxGapMinutes: watch.maxGapMinutes, feedWindowHours: watch.feedWindowHours,
    revision: watch.revision, lead: { id: watch.lead, name: watch.leadName }, ...(manual ? { manual } : {}),
    readings, repairs: await comparableRepairs(env, watch.asset, readings.at(-1)!.takenOn),
  }
}

export type VibrationEvidence = Awaited<ReturnType<typeof vibrationEvidence>>

export async function verifyVibrationEvidence(env: Bindings, actor: Actor, proposal: string, evidence: VibrationEvidence) {
  const watch = await vibrationWatch(env, evidence.meter)
  insist(watch?.proposal === proposal && watch.revision === evidence.revision && watch.leadActive &&
    watch.feedWindowHours === evidence.feedWindowHours, 'proposal_stale', 409)
  if (watch.manualRevision || evidence.manual) {
    const manual = await vibrationManual(env, watch, actor.today)
    insist(manual?.current && JSON.stringify(manual.reference) === JSON.stringify(evidence.manual), 'proposal_stale', 409)
  }
  const current = await vibrationTrend(env, watch, localNow(actor.zone))
  insist(current.status === 'early_warning', 'proposal_stale', 409)
  const cited = await vibrationTrend(env, watch, evidence.readings.at(-1)!.takenOn)
  const repairs = await comparableRepairs(env, watch.asset, evidence.readings.at(-1)!.takenOn)
  insist(cited.status === 'early_warning' && JSON.stringify(cited.readings) === JSON.stringify(evidence.readings) &&
    JSON.stringify(repairs) === JSON.stringify(evidence.repairs), 'proposal_stale', 409)
}

async function liveVibrationWarnings(env: Bindings, asset: string | null, clock: string) {
  const watches = await all<VibrationWatch>(env, `${VIBRATION_WATCHES}${asset ? ' AND a.id=?' : ''} ORDER BY a.tag, m.name`, ...(asset ? [asset] : []))
  return Promise.all(watches.map(async watch => {
    const [{ status, reason, readings }, manual] = await Promise.all([vibrationTrend(env, watch, clock), vibrationManual(env, watch, clock.slice(0, 10))])
    const manualNeedsReview = Boolean(watch.manualRevision && !manual?.current)
    return {
      meter: watch.meter, meterName: watch.name, asset: { id: watch.asset, tag: watch.assetTag, name: watch.assetName },
      unit: watch.unit, source: watch.source, warning: watch.warning, alarm: watch.alarm, maxGapMinutes: watch.maxGapMinutes,
      lead: { id: watch.lead, name: watch.leadName, active: Boolean(watch.leadActive) },
      manual, manualNeedsReview, proposal: status === 'early_warning' && watch.leadActive && !manualNeedsReview ? watch.proposal : null, status, reason, readings,
    }
  }))
}

/** A lead corrects a stop's classification with a reason; the stop and its earlier classifications stay. */
export async function classifyStop(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'register.manage')
  const [stop] = await classifiedStops(env, 'd.id = ?', input.text('downtime', { max: 100 }))
  insist(stop, 'downtime_not_found', 404)
  const next = await stopClass(env, input)
  const reason = input.text('reason', { max: 500 })
  const to = { planned: next.planned, failureMode: next.key }
  const from = { planned: stop.planned, failureMode: stop.failureMode?.key ?? null }
  insist(to.planned !== from.planned || to.failureMode !== from.failureMode, 'classification_unchanged', 409)
  const id = newId()
  await commit(env, [stmt(env, 'INSERT INTO gk_downtime_classes (id, downtime_id, planned, failure_mode, reason, recorded_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, stop.id, next.planned ? 1 : 0, next.failureMode, reason, actor.id, now())],
    { actor: actor.id, action: 'downtime.classify', subject: stop.asset_id, detail: { downtime: stop.id, workOrder: stop.work_order_id, from, to, reason } })
  return { id: stop.id, classification: id }
}

/** An asset's hour meter's good readings inside the window: operating hours between the first and last, and the unknown rest. */
async function coverage(env: Bindings, meter: Row | undefined, start: string, end: string) {
  const whole = minutesBetween(start, end) / 60
  if (!meter) return { meter: null, from: null, to: null, operatingHours: null, unknownHours: round1(whole) }
  const points = (await meterState(env, meter.id)).points.filter(point => point.at >= start && point.at <= end).toSorted((a, b) => a.at.localeCompare(b.at) || Number(a.normalized) - Number(b.normalized))
  if (points.length < 2) return { meter: meter.name as string, from: null, to: null, operatingHours: null, unknownHours: round1(whole) }
  const first = points[0], last = points.at(-1)!
  return { meter: meter.name as string, from: first.at, to: last.at, operatingHours: Number(last.normalized) - Number(first.normalized), unknownHours: round1((minutesBetween(start, first.at) + minutesBetween(last.at, end)) / 60) }
}

export async function reliability(env: Bindings, actor: Actor, url: URL) {
  requireCapability(actor, 'board.read')
  const params = url.searchParams
  const to = params.get('to') || actor.today, from = params.get('from') || addDays(to, -29)
  insist(isDate(from) && isDate(to) && from <= to && daysBetween(from, to) <= 366, 'invalid_period')
  // One site per installation today: naming any other site finds nothing (as ADMIN-006 and REPORT-004).
  const named = params.get('site'), place = await site(env)
  if (named) insist(place && named === place.name, 'site_not_found', 404)
  const assetId = params.get('asset') || null
  const asset = assetId ? await one(env, 'SELECT id, tag, name FROM gk_assets WHERE id = ?', assetId) : null
  if (assetId) insist(asset, 'asset_not_found', 404)
  const start = `${from}T00:00`, upTo = `${addDays(to, 1)}T00:00`, clock = localNow(actor.zone)
  const end = upTo < clock ? upTo : clock
  const scope = `d.started_on >= ? AND d.started_on < ? AND d.degraded = 0 ${assetId ? 'AND d.asset_id = ?' : ''}`, scopeArgs = [start, end, ...(assetId ? [assetId] : [])]
  const stops = await classifiedStops(env, scope, ...scopeArgs)
  const acknowledgements = await all(env, `SELECT subject, at FROM gk_audit WHERE action = 'workorder.acknowledge' AND subject IN (SELECT d.work_order_id FROM gk_downtime d WHERE ${scope}) ORDER BY at, seq`, ...scopeArgs)

  // Operating time per asset, from its hour meter.
  const hourMeters = new Map<string, Row>()
  for (const meter of await all(env, `SELECT id, asset_id, name FROM gk_meters WHERE kind = 'counter' AND lower(unit) IN (${HOUR_UNITS.map(() => '?').join(', ')}) ${assetId ? 'AND asset_id = ?' : ''} ORDER BY name, id`, ...HOUR_UNITS, ...(assetId ? [assetId] : [])))
    if (!hourMeters.has(meter.asset_id)) hourMeters.set(meter.asset_id, meter)
  const assetIds = [...new Set([...(assetId ? [assetId] : []), ...stops.map(stop => stop.asset_id), ...hourMeters.keys()])]
  const covered = new Map<string, Awaited<ReturnType<typeof coverage>>>()
  for (const id of assetIds) covered.set(id, await coverage(env, hourMeters.get(id), start, end))

  const failures = stops.filter(stop => !stop.planned).map(stop => {
    const span = covered.get(stop.asset_id)!
    const stoppedAt = zonedInstant(actor.zone, stop.started_on)
    const ack = acknowledgements.find(row => row.subject === stop.work_order_id && row.at >= stoppedAt)
    return {
      id: stop.id, asset: { id: stop.asset_id, tag: stop.asset_tag, name: stop.asset_name }, work: workRef(stop),
      started_on: stop.started_on, ended_on: stop.ended_on, minutes: stop.minutes, reason: stop.reason, failureMode: stop.failureMode, reclassified: stop.reclassified, classifications: stop.classifications,
      covered: Boolean(span.from && stop.started_on >= span.from && stop.started_on <= span.to!), acknowledgedAt: ack?.at ?? null, ackMinutes: ack ? (ack.at - stoppedAt) / 60_000 : null,
    }
  })
  const plannedStops = stops.filter(stop => stop.planned).map(stop => ({ id: stop.id, asset: { id: stop.asset_id, tag: stop.asset_tag, name: stop.asset_name }, work: workRef(stop), started_on: stop.started_on, ended_on: stop.ended_on, minutes: stop.minutes, reason: stop.reason, reclassified: stop.reclassified, classifications: stop.classifications }))

  const assets = assetIds.map(id => {
    const span = covered.get(id)!, mine = failures.filter(row => row.asset.id === id), inside = mine.filter(row => row.covered).length
    const seen = stops.find(stop => stop.asset_id === id)
    return { id, tag: seen?.asset_tag ?? null, name: seen?.asset_name ?? null, ...span, operatingHours: span.operatingHours === null ? null : round1(span.operatingHours), failures: mine.length, coveredFailures: inside, mtbfHours: span.operatingHours !== null && inside ? round1(span.operatingHours / inside) : null, _hours: span.operatingHours }
  }).filter(row => row.failures || row.operatingHours !== null || row.id === assetId)
  for (const row of assets) if (!row.tag) Object.assign(row, await one(env, 'SELECT tag, name FROM gk_assets WHERE id = ?', row.id))

  const operating = assets.reduce((sum, row) => sum + (row._hours ?? 0), 0)
  const inCoverage = failures.filter(row => row.covered).length
  const mtbf = { hours: inCoverage ? round1(operating / inCoverage) : null, operatingHours: round1(operating), failures: inCoverage, excluded: failures.length - inCoverage, unknownHours: round1(assets.reduce((sum, row) => sum + row.unknownHours, 0)) }
  const ended = failures.filter(row => row.ended_on)
  const mttr = { minutes: mean(ended.map(row => row.minutes!)), sample: ended.length, excluded: failures.length - ended.length }
  const acked = failures.filter(row => row.ackMinutes !== null)
  const mtta = { minutes: mean(acked.map(row => row.ackMinutes!)), sample: acked.length, excluded: failures.length - acked.length }

  // Failure Pareto and repeats, by the latest classification.
  const groups = new Map<string, { key: string | null; label: string; failures: typeof failures }>()
  for (const row of failures) {
    const key = row.failureMode?.key ?? null, entry = groups.get(key ?? '') ?? { key, label: row.failureMode?.label ?? 'Unclassified', failures: [] as typeof failures }
    entry.failures.push(row)
    groups.set(key ?? '', entry)
  }
  let running = 0
  const pareto = [...groups.values()].toSorted((a, b) => b.failures.length - a.failures.length || Number(a.key === null) - Number(b.key === null) || a.label.localeCompare(b.label))
    .map(group => { running += group.failures.length; return { key: group.key, label: group.label, count: group.failures.length, percent: percent(group.failures.length, failures.length), cumulativePercent: percent(running, failures.length), work: group.failures.map(row => row.work) } })
  const byAssetMode = new Map<string, typeof failures>()
  for (const row of failures.filter(row => row.failureMode)) { const key = `${row.asset.id}|${row.failureMode!.key}`; byAssetMode.set(key, [...(byAssetMode.get(key) ?? []), row]) }
  const repeats = [...byAssetMode.values()].filter(rows => rows.length > 1)
    .map(rows => ({ asset: rows[0].asset, failureMode: rows[0].failureMode, count: rows.length, failures: rows.map(row => ({ id: row.id, started_on: row.started_on, work: row.work })) }))

  return { site: place?.name ?? null, asset, from, to, window: { start, end }, today: actor.today, definitions: DEFINITIONS, mtbf, mttr, mtta,
    assets: assets.map(({ _hours, ...row }) => row), failures, plannedStops, pareto, repeats,
    vibrationWarnings: await liveVibrationWarnings(env, assetId, clock) }
}
