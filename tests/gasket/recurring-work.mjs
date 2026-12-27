// Local recurring-work journey. Use the installation fixture for persisted D1,
// and call the production form/JSON actions, views and page renderers with demo
// members. No login, mail transport or unrelated scheduled jobs are involved.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { harness } from './harness.mjs'

async function workshop(start, leadDays, run) {
  const server = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, ws: false, hmr: false, watch: null } })
  const load = name => server.ssrLoadModule('/src/gasket/' + name + '.ts')
  let first, local
  try {
    const { actions } = await load('actions'), { route } = await load('views'), { Input } = await load('input')
    const { at, all } = await load('core'), { today, zonedInstant } = await load('dates')
    const { demoPeople, demoOwner } = await load('demo-data')
    const zone = 'America/Los_Angeles'
    let instant, env
    const day = (date, time = '08:00') => { instant = zonedInstant(zone, date + 'T' + time) }
    async function restart() {
      await local?.stop()
      local = await harness({ installation: first?.installation, clockInstant: instant, bindings: { MAIL_PROVIDER: 'none' } })
      first ??= local
      env = Object.assign(local.vars, { DB: await local.database() })
    }
    day(start)
    await restart()
    const people = [...demoPeople.slice(0, 4), ['host', demoOwner, 'owner']]
    const members = new Map(people.map(([id, name, role]) => [id, { id, name, role, email: id + '@example.test', zone }]))
    const actor = id => ({ ...members.get(id), today: today(zone, instant) })
    await env.DB.batch([...members.values()].map(({ id, name, role, email }) => env.DB.prepare(
      'INSERT INTO gk_members (id, name, role, email, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, name, role, email, instant)))

    const post = (name, fields = {}, who = 'ray', form = false) => at(instant++, async () => {
      const req = new Request(local.origin + (form ? '/app/do/' : '/api/gasket/') + name, {
        method: 'POST', ...(form ? { body: new URLSearchParams(fields) }
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields) }),
      })
      return actions[name](env, actor(who), await Input.from(req), req)
    })
    const read = (path, who = 'ray') => at(instant, async () => {
      const url = new URL('/api/gasket/' + path, local.origin)
      const { view, id } = route(url.pathname.slice('/api/gasket/'.length))
      return view(env, actor(who), id, url)
    })
    const { workPage, workOrderPage } = await load('ui/work')
    const { exceptionsCard } = await load('ui/calendar')
    const pages = {
      '/app': workPage,
      '/app/schedules': (await load('ui/schedules')).schedulesPage,
      '/app/planning': (await load('ui/planning')).planningPage,
      '/app/board': (await load('ui/board')).boardPage,
    }
    const screen = (path, who = 'ray') => at(instant, async () => {
      const url = new URL(path, local.origin)
      const page = url.pathname.startsWith('/app/work/')
        ? await workOrderPage(env, actor(who), url.pathname.split('/').at(-1), url)
        : await pages[url.pathname](env, actor(who), url)
      return (await page.text()).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
    })
    const generate = async () => (await post('workorders.generate', {}, 'ray', true)).created
    const catchUp = async () => {
      const pm = (await read('automation', 'host')).rules.find(row => row.id === 'pm')
      const job = await post('automation.catchup', { rule: 'pm', revision: pm.revision }, 'host')
      return job.output.created
    }
    const order = (id, who = 'ray') => read('work/' + id, who)
    const change = async (id, action, fields = {}, who = 'marcus') => post('workorder.' + action,
      { workOrder: id, version: (await order(id, who)).version, ...fields }, who, true)
    const approve = id => change(id, 'review', { decision: 'approve' }, 'dana')
    const submit = async (id, who = 'marcus') => {
      const { items } = await order(id, who)
      await post('workorder.results', { workOrder: id, outcome: items.map(() => 'pass') }, who)
      await change(id, 'submit', {}, who)
    }
    await post('site.configure', { name: 'Paper Lantern Workshop', timezone: zone, leadDays }, 'host')
    await run({ day, restart, post, read, screen, exceptionsCard, generate, catchUp, order, change, submit, approve,
      rows: sql => all(env, sql), schedules: async () => new Map((await read('schedules')).map(row => [row.id, row])) })
  } finally {
    await local?.stop()
    await first?.close()
    await server.close()
  }
}

async function lateReview({ day, restart, post, read, screen, generate, catchUp, order, change, submit, approve, rows, schedules }) {
  const empty = await screen('/app/schedules')
  assert.ok(empty.includes('Register an asset first') && empty.includes('No automatic run recorded yet'))
  const asset = (await post('asset.create', { tag: 'LBL-07', name: 'Label printer', location: 'Paper bench' }, 'ray', true)).id
  const checklist = (await post('checklist.create', { name: 'Printer clean', items: 'Wipe casing\nCheck tray' }, 'ray', true)).id
  const weekly = { asset, checklist, everyDays: 7, firstDue: '2027-03-08' }
  const fixed = (await post('schedule.create', { ...weekly, title: 'Case clean', cadence: 'fixed' }, 'ray', true)).id
  const moving = (await post('schedule.create', { ...weekly, title: 'Tray clean', cadence: 'completion', assignee: 'keisha', observeClosures: 'no' }, 'ray', true)).id
  await post('closure.add', { startsOn: '2027-03-08', kind: 'holiday', label: 'Paper stocktake' })
  const dates = async () => {
    const list = await schedules()
    return [fixed, moving].map(id => list.get(id).next_due_date)
  }
  const initial = ['2027-03-09', '2027-03-08']
  assert.deepEqual(await dates(), initial)
  assert.equal((await schedules()).get(moving).revision, 1, 'an independent schedule did not change')
  const waiting = await screen('/app?tab=overdue')
  assert.ok(waiting.includes('2 calendar schedules ready to issue · 2 overdue') && waiting.includes('LBL-07 · Tray clean'))
  assert.ok(waiting.includes('Overdue visits still need work orders'))
  const issued = await generate()
  assert.equal(issued.length, 2)
  assert.deepEqual(await generate(), [])
  const a = issued.find(row => row.schedule === fixed).id, b = issued.find(row => row.schedule === moving).id
  await change(a, 'assign', { assignee: 'marcus', note: 'Use the upper tray' }, 'ray')
  await change(a, 'results', { 'outcome-0': 'pass', 'note-0': 'Cover clean' })
  const progress = await screen('/app?tab=progress')
  assert.ok(progress.includes('Today 2 Overdue 2 In progress 1') && progress.includes('Overdue 1 day In progress'))
  assert.ok((await screen('/app/planning')).includes('Mar 9, 2027 Overdue In progress'))
  await post('checklist.revise', { checklist, items: ['Wipe casing', 'Check tray', 'Clear paper scraps'], note: 'Add a step' })

  day('2027-03-11')
  await restart()
  const saved = await order(a, 'marcus')
  assert.deepEqual([saved.status, saved.assignee_id, saved.checklist_revision, saved.items.length, saved.items[0].result.note],
    ['in_progress', 'marcus', 1, 2, 'Cover clean'])
  assert.deepEqual(await generate(), [])
  await change(a, 'results', { 'outcome-1': 'pass', 'note-1': 'Tray clear' })
  await change(a, 'submit')
  assert.deepEqual(await dates(), initial)
  assert.equal((await read('board')).awaitingReview[0].id, a)
  await change(a, 'review', { decision: 'return', reason: 'Specify tray' }, 'dana')
  assert.ok((await screen('/app', 'marcus')).includes('Overdue 2 days Returned'))
  assert.ok((await screen('/app/planning')).includes('Mar 9, 2027 Overdue Returned'))
  assert.ok((await screen('/app/schedules')).includes('Returned · ' + saved.assignee_name))
  assert.equal((await order(a, 'marcus')).reviews[0].reason, 'Specify tray')
  assert.deepEqual(await dates(), initial)
  await change(a, 'results', { 'outcome-1': 'pass', 'note-1': 'Upper tray clear' })
  await change(a, 'submit')
  await submit(b, 'keisha')
  day('2027-03-16', '20:30') // Already March 17 in UTC, after the site's DST change.
  assert.deepEqual(await dates(), initial)
  await approve(a)
  assert.deepEqual(await dates(), ['2027-03-15', '2027-03-08'])
  await assert.rejects(approve(a), { code: 'not_submitted', status: 409 })
  await approve(b)
  assert.deepEqual(await dates(), ['2027-03-15', '2027-03-23'])
  assert.ok((await screen('/app/work/' + a)).includes('Next due Mar 15, 2027'))
  assert.ok((await screen('/app/board')).includes('Check Schedules for visits without orders'))
  assert.ok((await screen('/app/planning')).includes('Check Schedules for visits awaiting issue'))
  const outcomes = async () => (await read('performance?from=2027-03-01&to=2027-03-31')).compliance.occurrences.map(row => row.outcome)
  assert.deepEqual(await outcomes(), ['late', 'late', 'ungenerated'])
  const caught = await catchUp()
  assert.deepEqual(caught.map(row => row.occurrence), [fixed + '@2027-03-15'])
  assert.deepEqual(await catchUp(), [])

  day('2027-03-17')
  await restart()
  assert.deepEqual(await generate(), [])
  const next = caught[0].id
  assert.deepEqual((await read('work')).map(row => row.id), [next])
  assert.deepEqual((await read('planning')).work.map(row => [row.id, row.overdue]), [[next, true]])
  assert.ok((await screen('/app/planning')).includes('Mar 15, 2027 Overdue Open'))
  assert.deepEqual((await read('board')).overdue.map(row => row.id), [next])
  assert.equal((await schedules()).get(fixed).open_work, next)
  const history = await read('assets/' + asset + '/history')
  assert.deepEqual(history.orders.map(row => [row.due_date, row.revision]).sort(),
    [['2027-03-08', 1], ['2027-03-09', 1], ['2027-03-15', 2]])
  assert.ok(history.events.some(row => row.what === 'Work order issued by the scheduler'))
  assert.deepEqual(await outcomes(), ['late', 'late', 'overdue'])
  await change(next, 'assign', { assignee: 'marcus' }, 'ray')
  await submit(next)
  await approve(next)
  assert.deepEqual(await dates(), ['2027-03-22', '2027-03-23'])
  day('2027-03-21')
  assert.deepEqual((await generate()).map(row => row.due), ['2027-03-22'])
  day('2027-03-22')
  assert.deepEqual((await catchUp()).map(row => row.due), ['2027-03-23'])
  assert.deepEqual(await generate(), [])
  // Compare the screens against persisted orders and the hand-counted calendar.
  const actual = await rows('SELECT occurrence, status FROM gk_work_orders ORDER BY due_date')
  assert.deepEqual(actual.map(row => [row.occurrence, row.status]), [
    [moving + '@2027-03-08', 'closed'], [fixed + '@2027-03-09', 'closed'], [fixed + '@2027-03-15', 'closed'],
    [fixed + '@2027-03-22', 'open'], [moving + '@2027-03-23', 'open'],
  ])
}

// Render the saved visits twice with the paper tray labels exchanged. The two
// deferrals have the same title and dates, so match each by its recorded reason.
export function assertPaperHistory(exceptionsCard, visits) {
  const trays = [{ asset_tag: 'TR-14', asset_name: 'Cobalt tray' }, { asset_tag: 'TR-52', asset_name: 'Sage tray' }]
  const date = day => new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
  for (const labels of [trays, trays.toReversed()]) {
    const display = visits.map((visit, i) => ({ ...visit, title: 'Paper inventory', ...labels[i] }))
    const rows = [...exceptionsCard(display).html.matchAll(/<tr\b[^>]*>\s*<td\b.*?<\/tr>/gs)]
      .map(([row]) => row.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '))
    assert.equal(rows.length, visits.reduce((count, visit) => count + visit.exceptions.length, 0))
    for (const [i, visit] of visits.entries()) {
      for (const item of visit.exceptions) {
        const row = rows.find(text => text.includes(item.reason))
        assert.ok(row, item.reason)
        for (const value of [display[i].title, labels[i].asset_tag, labels[i].asset_name, date(item.occurrence), date(visit.next_due_date)]) {
          assert.ok(row.includes(value), `${item.reason} lost ${value}`)
        }
        if (item.until) assert.ok(row.includes(date(item.until)))
        const other = labels[1 - i]
        assert.ok(!row.includes(other.asset_tag) && !row.includes(other.asset_name), `${item.reason} also names the other tray`)
      }
    }
  }
}

async function earlyReview({ day, post, read, screen, exceptionsCard, generate, catchUp, order, submit, approve, schedules }) {
  const asset = (await post('asset.create', { tag: 'CAR-02', name: 'Card sorter', location: 'Dispatch' })).id
  const checklist = (await post('checklist.create', { name: 'Clear sorter', items: ['Empty the paper tray'] })).id
  const create = async (title, fields) => (await post('schedule.create',
    { title, asset, checklist, assignee: 'marcus', everyDays: 7, firstDue: '2027-03-08', ...fields })).id
  const weekdays = ['1', '2', '3', '4', '5']
  const daily = await create('Weekday tray', { firstDue: '2027-03-06', everyDays: 1, weekdays })
  const weekly = await create('Weekly tray', { cadence: 'completion' })
  const preview = await post('schedule.edit', { schedule: daily, revision: 1, everyDays: 1, weekdays, preview: true })
  assert.deepEqual(preview.before, ['2027-03-08', '2027-03-09', '2027-03-10', '2027-03-11', '2027-03-12'])
  assert.deepEqual(preview.after, preview.before)
  assert.equal((await schedules()).get(daily).revision, 1)
  const issued = await catchUp()
  assert.equal(issued.length, 2)
  assert.ok((await screen('/app?state=open')).includes('Weekly tray'))
  for (const { id } of issued) {
    await submit(id)
    await approve(id)
  }
  const next = await schedules()
  assert.deepEqual([next.get(daily).next_due_date, next.get(weekly).next_due_date], ['2027-03-09', '2027-03-15'])
  assert.deepEqual(await generate(), [])
  assert.deepEqual(await catchUp(), [])
  assert.equal((await read('work?state=closed')).length, 2)

  // Cancel, reopen, then move the order onto its successor's date and cancel
  // again. A deliberate reissue can settle this visit only once.
  const move = async (work, due) => {
    const result = await post('workorders.bulk', { workOrder: [work], version: [String((await order(work)).version)], action: 'reschedule', due })
    assert.equal(result.rows[0].outcome, 'changed')
  }
  day('2027-03-02')
  const [original] = await generate()
  assert.equal(original.due, '2027-03-09')
  const retry = { workOrder: original.id, reason: 'Shift handoff' }
  await post('workorder.cancel', retry)
  assert.equal((await post('workorder.reopen', retry)).status, 'open')
  await move(original.id, '2027-03-10')
  await post('workorder.cancel', retry)
  assert.deepEqual(await catchUp(), [])
  const [replacement] = await generate()
  assert.equal(replacement.occurrence, original.occurrence)
  await submit(replacement.id)
  await approve(replacement.id)
  await assert.rejects(post('workorder.reopen', retry), { code: 'occurrence_moved', status: 409 })
  assert.equal((await schedules()).get(daily).next_due_date, '2027-03-10')
  assert.ok((await read('assets/' + asset + '/history')).events.some(row => row.what === 'Work order reopened: Shift handoff'))

  const deferred = await create('Separate weekly clean', { firstDue: '2027-03-01' })
  const [visit] = await generate()
  const request = await post('schedule.defer', { schedule: deferred, until: '2027-03-15', reason: 'Bench in use' })
  await post('schedule.exception', { exception: request.id, decision: 'approve' }, 'dana')
  const moved = await post('schedule.edit', { schedule: deferred, revision: (await schedules()).get(deferred).revision, everyDays: 7, preview: true })
  assert.deepEqual(moved.before, ['2027-03-15', '2027-03-08', '2027-03-22', '2027-03-29', '2027-04-05'])
  assert.deepEqual(moved.after, moved.before)
  assert.equal(moved.issued[0].due_date, '2027-03-15')
  await move(visit.id, '2027-03-09')
  day('2027-03-11')
  await submit(visit.id)
  await approve(visit.id)
  const final = await schedules()
  assert.equal(final.get(deferred).next_due_date, '2027-03-08', 'the deferred visit did not cover the intervening week')
  assert.equal(final.get(weekly).next_due_date, '2027-03-15')
  const caught = await catchUp()
  assert.deepEqual(caught.map(row => row.due).sort(), ['2027-03-08', '2027-03-10', '2027-03-15'])
  assert.deepEqual(await generate(), [])
  const intervening = caught.find(row => row.schedule === deferred).id
  await submit(intervening)
  await approve(intervening)
  assert.equal((await schedules()).get(deferred).next_due_date, '2027-03-22', 'the approved deferral covered the 15th once')

  // A deferred visit can also have been explicitly skipped, without an order.
  const skipped = await create('Tray wipe', { firstDue: '2027-03-01' })
  const defer = await post('schedule.defer', { schedule: skipped, until: '2027-03-15', reason: 'Desk in use' })
  await post('schedule.exception', { exception: defer.id, decision: 'approve' }, 'dana')
  day('2027-03-16')
  const skip = await post('schedule.skip', { schedule: skipped, reason: 'Printer was packed away' })
  const history = await schedules()
  assert.equal(history.get(skipped).next_due_date, '2027-03-15')
  assertPaperHistory(exceptionsCard, [history.get(deferred), history.get(skipped)])
  await post('schedule.exception', { exception: skip.id, decision: 'approve' }, 'dana')
  const prior = (await generate()).find(row => row.schedule === skipped)
  assert.equal(prior.due, '2027-03-08')
  await submit(prior.id)
  await approve(prior.id)
  assert.equal((await schedules()).get(skipped).next_due_date, '2027-03-22')
  assert.deepEqual((await catchUp()).map(row => row.due), ['2027-03-22'])
  assert.deepEqual(await generate(), [])
  const outcomes = (await read('performance?from=2027-03-01&to=2027-03-31')).compliance.occurrences
  assert.deepEqual(outcomes.filter(row => row.schedule === skipped).map(row => [row.due_date, row.outcome]),
    [['2027-03-08', 'late'], ['2027-03-15', 'skipped'], ['2027-03-22', 'pending']])
}

async function longLead({ day, post, read, generate, catchUp, schedules, submit, approve }) {
  const asset = (await post('asset.create', { tag: 'P-04', name: 'Label printer', location: 'Dispatch' })).id
  const checklist = (await post('checklist.create', { name: 'Paper tray', items: ['Remove scraps'] })).id
  const weekly = { asset, checklist, everyDays: 7, assignee: 'marcus' }
  const schedule = (await post('schedule.create', { ...weekly, title: 'Weekly tray', firstDue: '2027-05-17', cadence: 'completion' })).id
  const deferred = (await post('schedule.create', { ...weekly, title: 'Case clean', firstDue: '2027-05-31' })).id
  const request = await post('schedule.defer', { schedule: deferred, until: '2027-06-03', reason: 'Dispatch desk in use' })
  await post('schedule.exception', { exception: request.id, decision: 'approve' }, 'dana')
  const holiday = await post('closure.add', { kind: 'shutdown', startsOn: '2027-05-31', endsOn: '2027-06-02', label: 'Stocktake' })
  await post('closure.remove', { closure: holiday.id })
  assert.equal((await schedules()).get(deferred).next_due_date, '2027-06-03', 'removing a closure preserves an independently approved date')
  // With a 14-day lead, closing the 17th on the 3rd leaves the 10th owed.
  // The next approval must not issue another copy of the 17th.
  for (const [today, due] of [['2027-05-03', '2027-05-17'], ['2027-05-10', '2027-05-10']]) {
    day(today)
    const issued = await generate()
    assert.deepEqual(issued.map(row => row.due), [due])
    if (due === '2027-05-10') {
      await assert.rejects(post('schedule.defer', { schedule, until: '2027-05-17', reason: 'Desk booked' }),
        { code: 'occurrence_settled', status: 409 })
      assert.equal((await schedules()).get(schedule).next_due_date, due)
    }
    await submit(issued[0].id)
    await approve(issued[0].id)
    const { revision } = (await schedules()).get(schedule)
    const preview = await post('schedule.edit', { schedule, revision, everyDays: 7, preview: true })
    assert.deepEqual(preview.before, preview.after)
    assert.ok(!preview.after.includes('2027-05-17'))
  }
  const last = await generate()
  assert.deepEqual(last.map(row => row.due), ['2027-05-24'])
  assert.deepEqual(await generate(), [])
  const move = await post('schedule.defer', { schedule, until: '2027-05-26', reason: 'Bench unavailable' })
  await post('schedule.exception', { exception: move.id, decision: 'approve' }, 'dana')
  await post('workorder.cancel', { workOrder: last[0].id, reason: 'Shift cancelled' })
  day('2027-05-12')
  const { coverage } = await read('automation', 'host')
  assert.equal(coverage.find(row => row.id === schedule).status, 'cancelled_occurrence_owed')
  assert.deepEqual(await catchUp(), [])
  assert.deepEqual((await generate()).map(row => row.due), ['2027-05-26'])
}

async function monthEnd({ day, restart, post, catchUp, schedules, submit, approve, rows }) {
  const asset = (await post('asset.create', { tag: 'LP-31', name: 'Label printer', location: 'Paper bench' })).id
  const checklist = (await post('checklist.create', { name: 'Tidy tray', items: ['Empty paper scraps'] })).id
  const monthly = { asset, checklist, everyMonths: 1, assignee: 'marcus' }
  const fixed = (await post('schedule.create', { ...monthly, title: 'Tray tidy', firstDue: '2027-01-31' })).id
  const early = (await post('schedule.create', { ...monthly, title: 'Case clean', firstDue: '2027-02-28', cadence: 'completion' })).id
  assert.deepEqual(await catchUp(), [])
  // Both enter the 28-day window before the next shift. Restart again after
  // catch-up, before anyone has opened the work.
  day('2027-01-31', '20:30')
  await restart()
  const issued = await catchUp()
  assert.deepEqual(issued.map(row => row.due).sort(), ['2027-01-31', '2027-02-28'])
  await restart()
  assert.deepEqual(await catchUp(), [])
  for (const { id } of issued) {
    await submit(id)
    await approve(id)
  }
  const dates = await schedules()
  // The early visit already covered February. The approval was January 31
  // locally, not the clamped 28th and not February 1 in UTC.
  assert.equal(dates.get(early).next_due_date, '2027-03-31')
  assert.equal(dates.get(fixed).next_due_date, '2027-02-28')
  const next = await catchUp()
  assert.deepEqual(next.map(row => row.occurrence), [fixed + '@2027-02-28'])
  day('2027-02-28')
  await submit(next[0].id)
  await approve(next[0].id)
  assert.equal((await schedules()).get(fixed).next_due_date, '2027-03-31')
  assert.deepEqual(await catchUp(), [])
  assert.equal((await rows("SELECT COUNT(*) AS n FROM gk_work_orders WHERE status = 'closed'"))[0].n, 3)
}

export async function recurringWorkJourney() {
  await workshop('2027-03-10', 1, lateReview)
  console.log('Recurring work passed through late review, restart, catch-up and the next two visits.')
  await workshop('2027-03-01', 7, earlyReview)
  console.log('Early review, calendar collisions, cancellation, reissue and deferral passed.')
  await workshop('2027-05-03', 14, longLead)
  console.log('Long lead time, distinct completion intervals and closure removal passed.')
  await workshop('2027-01-01', 28, monthEnd)
  console.log('Two restarts across a due window and the January–March dates passed.')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await recurringWorkJourney()
