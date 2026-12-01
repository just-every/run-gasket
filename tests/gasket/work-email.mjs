import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { harness } from './harness.mjs'
import { installation } from './installation.mjs'

export async function workEmailJourney() {
  const disk = await installation()
  const midnight = Date.parse('2026-10-20T04:00:00Z')
  const day = '2026-10-20'
  const minute = 60_000
  let h
  try {
    await disk.migrate()
    h = await harness({ installation: disk, clockInstant: midnight, pmGate: true })
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Harbour Workshop', timezone: 'America/New_York' })
    const add = async (name, role) => {
      const email = `${name}@example.test`
      const { id } = await h.api('access.give', owner, { name, role, email })
      return { id, email, cookie: await h.signIn(email) }
    }
    const tech = await add('technician', 'maintainer')
    const next = await add('replacement', 'maintainer')
    const reviewer = await add('reviewer', 'supervisor')
    const lead = await add('planner', 'lead')
    const ownerId = (await h.api('me', owner)).id
    const tick = async (minutes = 0, scheduledMinutes = minutes) => {
      assert.equal((await h.setClockInstant(midnight + minutes * minute)).status, 204)
      return h.scheduled('*/15 * * * *', midnight + scheduledMinutes * minute)
    }
    const work = (id, cookie = owner) => h.api(`work/${id}`, cookie)
    const ledger = (cookie = tech.cookie) => h.api('work-email', cookie)
    const page = async cookie => (await h.raw('/app/notices', { cookie })).text()
    const mailFor = id => h.mails.filter(mail => mail.text?.includes(`/app/work/${id}`))
    const readDelivery = async (id, event, cookie = tech.cookie) =>
      (await ledger(cookie)).deliveries.find(row => row.work === id && row.event === event)
    const prefs = { generated: 'yes', reassigned: 'yes', rescheduled: 'yes', returned: 'yes', review_ready: 'yes',
      quietStart: '22:00', quietEnd: '06:00' }

    await h.api('work-email', undefined, undefined, 401)
    const otherSite = { cookie: tech.cookie, headers: { 'x-gasket-site': 'foreign-site' } }
    assert.equal((await h.raw('/api/gasket/work-email', otherSite)).status, 404)
    assert.equal((await h.raw('/api/gasket/workemail.preference', { ...otherSite, body: prefs })).status, 404)
    await h.api('workemail.preference', tech.cookie, { ...prefs, member: next.id }, 400)
    assert.equal((await h.api('workemail.preference', tech.cookie, { ...prefs, quietEnd: '24:00' }, 400)).error, 'invalid_quiet_hours')
    assert.equal((await h.submit('workemail.preference', tech.cookie, prefs, '/app/notices')).searchParams.get('notice'), 'Saved.')
    assert.deepEqual((await ledger()).preferences, { disabled: ['assigned'], quietStart: '22:00', quietEnd: '06:00', timezone: 'America/New_York' })
    assert.deepEqual((await ledger(next.cookie)).preferences.disabled, [])
    await h.api('language.preference', tech.cookie, { locale: 'es-US' })

    const asset = (await h.api('asset.create', owner, { name: 'Conveyor', tag: 'CV-01', location: 'Workshop' })).id
    const checklist = (await h.api('checklist.create', owner, { name: 'Conveyor check', items: ['Inspect the belt'] })).id
    const schedule = (await h.api('schedule.create', owner, { asset, checklist, title: 'Check conveyor', assignee: tech.id, firstDue: day, everyDays: 30 })).id
    const disabled = (await h.api('workorder.create', lead.cookie, { asset, title: 'Check shield', assignee: tech.id, due: day })).id
    await tick()
    const generated = (await h.api('schedules', owner)).find(row => row.id === schedule).open_work
    assert.ok(generated, 'the cron generated assigned work')
    assert.equal(mailFor(generated).length, 0)
    assert.equal((await readDelivery(generated, 'generated')).state, 'deferred')
    assert.equal((await readDelivery(disabled, 'assigned')).reason, 'event_disabled')
    assert.match(await page(tech.cookie), /Held for quiet hours/)
    assert.match(await page(tech.cookie), /Disabled in your preferences/)
    assert.equal((await ledger(next.cookie)).deliveries.length, 0)
    await tick(345.1, 345)
    assert.equal(mailFor(generated).length, 0)
    await tick(360, 345) // A late cron event uses the current local time.
    assert.equal(mailFor(generated).length, 1, 'a late prior run does not delay the first tick after quiet hours')
    await tick(360)
    assert.equal(mailFor(disabled).length, 0)
    assert.equal(mailFor(generated).length, 1)
    const [message] = mailFor(generated)
    assert.deepEqual(message.to, [tech.email])
    assert.match(message.subject, /Orden de trabajo generada/)
    const link = new URL(message.text.match(/https:\/\/\S+/)[0])
    assert.equal(link.origin, h.origin)
    assert.equal(link.pathname, `/app/work/${generated}`)
    const signedOut = await h.raw(link.pathname)
    assert.equal(signedOut.status, 303)
    assert.equal(new URL(signedOut.headers.get('location'), h.origin).searchParams.get('returnTo'), link.pathname)
    assert.equal((await h.raw(link.pathname, { cookie: tech.cookie })).status, 200)
    assert.equal((await readDelivery(generated, 'generated')).state, 'accepted')
    assert.equal((await work(generated)).acknowledged_at, null)
    await h.api('workorder.acknowledge', tech.cookie, { workOrder: generated })
    assert.ok((await work(generated)).acknowledged_at)

    // Replay an actual API write; its receipt and the delivery claim both survive.
    const create = { asset, title: 'Repair conveyor guard', due: day, assignee: ownerId }
    const keyedCreate = async () => {
      const response = await h.raw('/api/gasket/workorder.create', { cookie: lead.cookie, body: create, headers: { 'idempotency-key': 'work-email-create' } })
      assert.equal(response.status, 200)
      return response.json()
    }
    const { id: order } = await keyedCreate()
    assert.equal((await keyedCreate()).id, order)
    await tick(360)
    assert.equal(mailFor(order).length, 1)
    assert.deepEqual(mailFor(order)[0].to, ['owner@example.test'])

    // A former assignee who contributed cannot review. The supervisor can.
    await h.api('finding.record', owner, { workOrder: order, severity: 'low', text: 'Guard screws tightened' })
    await h.submit('workorder.assign', lead.cookie, { workOrder: order, assignee: next.id }, `/app/work/${order}`)
    await tick(375)
    assert.equal((await readDelivery(order, 'reassigned', next.cookie)).state, 'accepted')
    const reschedule = { action: 'reschedule', workOrder: [order], version: [String((await work(order)).version)], due: '2026-10-22' }
    assert.equal((await h.api('workorders.bulk', lead.cookie, { ...reschedule, preview: true })).rows[0].outcome, 'would_change')
    assert.equal(await readDelivery(order, 'rescheduled', next.cookie), undefined)
    assert.equal((await h.api('workorders.bulk', lead.cookie, reschedule)).rows[0].outcome, 'changed')
    assert.equal((await h.api('workorders.bulk', lead.cookie, reschedule)).rows[0].outcome, 'stale')
    await tick(390)
    assert.equal((await readDelivery(order, 'rescheduled', next.cookie)).state, 'accepted')
    await h.api('workorder.acknowledge', next.cookie, { workOrder: order })
    const submitted = await h.api('workorder.submit', next.cookie, { workOrder: order, version: (await work(order)).version })
    await tick(405)
    assert.equal((await readDelivery(order, 'review_ready', reviewer.cookie)).state, 'accepted')
    assert.equal(await readDelivery(order, 'review_ready', owner), undefined)
    assert.equal(await readDelivery(order, 'review_ready', lead.cookie), undefined)
    assert.equal(await readDelivery(order, 'review_ready', next.cookie), undefined)

    const returned = await h.submit('workorder.review', reviewer.cookie, {
      workOrder: order, version: String(submitted.version), decision: 'return', reason: 'Check torque again',
    }, `/app/work/${order}`)
    assert.equal(returned.searchParams.get('notice'), 'Saved.')
    h.setMailOutcome('rejected')
    await tick(420)
    assert.equal((await readDelivery(order, 'returned', next.cookie)).state, 'rejected')
    assert.match(await page(next.cookie), /Provider rejected email/)
    assert.match(await page(owner), /Work-order email problems[\s\S]*replacement[\s\S]*Provider rejected email/)
    assert.equal((await ledger(lead.cookie)).problems.length, 0)
    assert.deepEqual(mailFor(order).map(mail => [mail.subject.split(' · ')[0], mail.to[0]]), [
      ['Work order assigned', 'owner@example.test'],
      ['Work order reassigned', next.email],
      ['Work order rescheduled', next.email],
      ['Work order ready for review', reviewer.email],
      ['Work order returned', next.email],
    ])
    const rejection = await readDelivery(order, 'returned', next.cookie)
    await tick(420)
    assert.equal(mailFor(order).length, 5)
    const { vars } = h
    await h.close()
    h = await harness({ installation: disk, vars, clockInstant: midnight + 435 * minute, pmGate: true })
    await tick(435)
    assert.equal((await keyedCreate()).id, order)
    await tick(450)
    assert.deepEqual(await readDelivery(order, 'returned', next.cookie), rejection)
    assert.deepEqual(h.mails, [], 'no event resubmits after restarting the worker')

    const handedOff = (await h.api('workorder.create', lead.cookie, { ...create, assignee: next.id })).id
    await h.api('workorder.assign', lead.cookie, { workOrder: handedOff, assignee: tech.id })
    await tick(465)
    assert.deepEqual(mailFor(handedOff).map(mail => mail.to), [[tech.email]])
    assert.equal((await readDelivery(handedOff, 'assigned', next.cookie)).state, 'excluded')
    const revoked = (await h.api('workorder.create', lead.cookie, { ...create, assignee: next.id })).id
    await h.api('access.end', owner, { member: next.id })
    await tick(480)
    assert.equal(mailFor(revoked).length, 0, 'ending access prevents queued mail from being submitted')
    await h.api('work-email', next.cookie, undefined, 401)
  } finally {
    await h?.close()
    await disk.remove()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await workEmailJourney()
  console.log('PM-005 work-order email journey passed')
}
