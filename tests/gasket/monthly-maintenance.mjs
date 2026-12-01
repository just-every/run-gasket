import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { harness } from './harness.mjs'
import { dataset } from './report-pack-assertions.mjs'

const cron = '*/15 * * * *'
const zone = 'America/New_York'
const settings = '/app/settings/reports'
const monthlyForm = settings + '?pack=monthly-maintenance'

export async function monthlyMaintenanceJourney() {
  const h = await harness({ clockInstant: Date.parse('2028-03-01T03:00:00Z'), generationGate: true })
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Monthly maintenance plant', timezone: zone })
    const ownerId = (await h.api('me', owner)).id
    const technician = (await h.api('access.give', owner, { name: 'Teo', email: 'teo@example.test', role: 'maintainer' })).id
    const tech = await h.signIn('teo@example.test')
    const pump = (await h.api('asset.create', owner, { tag: 'P-1', name: 'Circulation pump', location: 'Line 1' })).id
    const oven = (await h.api('asset.create', owner, { tag: 'O-2', name: 'Cure oven', location: 'Line 2' })).id
    const meter = (await h.api('meter.create', owner, { asset: pump, name: 'Run hours', unit: 'h', kind: 'counter', feedWindowHours: 168 })).id
    for (const [takenOn, value] of [['2028-02-25T08:00', '100'], ['2028-02-29T20:00', '148']]) {
      const reading = await h.api('meter.feed', owner, { meter, source: 'Test historian', takenOn, value })
      assert.equal(reading.quality, 'good')
    }

    const checklist = (await h.api('checklist.create', owner, { name: 'Pump inspection', items: ['Inspect seal'] })).id
    const schedulePm = (title, firstDue) => h.api('schedule.create', owner, { asset: pump, checklist, title, everyDays: 30, firstDue, assignee: technician })
    const complete = await schedulePm('Inspect pump seal', '2028-02-29')
    const generated = (await h.api('workorders.generate', owner, {})).created
    const pmWork = generated.find(row => row.schedule === complete.id).id
    await h.api('workorder.results', tech, { workOrder: pmWork, outcome: ['pass'], note: [''] })
    await h.api('workorder.submit', tech, { workOrder: pmWork, version: (await h.api(`work/${pmWork}`, tech)).version })
    const missedPm = await schedulePm('Awaiting inspection', '2028-02-28')
    const pmRule = (await h.api('automation', owner)).rules.find(rule => rule.id === 'pm')
    await h.api('automation.control', owner, { rule: 'pm', revision: pmRule.revision, paused: true, reason: 'Retain the missed occurrence' })
    await schedulePm('March inspection', '2028-03-01')

    const recordStop = async (asset, reason, startedOn, endedOn, planned = false) => {
      const work = (await h.api('workorder.create', owner, { asset, title: reason, due: '2028-03-01', assignee: technician })).id
      const stop = (await h.api('downtime.start', tech, { workOrder: work, startedOn, reason, planned })).downtime
      if (endedOn) await h.api('downtime.end', tech, { workOrder: work, endedOn })
      return { work, stop }
    }
    await recordStop(pump, 'January stop', '2028-01-31T22:00', '2028-01-31T23:59')
    const firstFailure = await recordStop(pump, 'Pump seal failure', '2028-02-26T12:00', '2028-02-26T13:00')
    await recordStop(pump, 'Planned isolation', '2028-02-29T21:00', '2028-02-29T21:10', true)
    await h.api('labor.rate', owner, { person: technician, amount: '9876.54', overtimeAfterMinutes: 60, overtimeMultiplier: 175 })

    const page = async path => {
      const response = await h.raw(path, { cookie: owner })
      assert.equal(response.status, 200, path)
      return response.text()
    }
    assert.ok((await page(settings)).includes(`href="${monthlyForm}"`))
    const form = await page(monthlyForm)
    assert.match(form, /previous site-local calendar month/)
    assert.match(form, /name="report" value="monthly-maintenance"/)
    assert.match(form, /name="firstDay" value="2028-03-01"/)
    assert.doesNotMatch(form, /name="weekday"/)
    const body = { name: 'February maintenance', report: 'monthly-maintenance', revision: 0, clock: '00:15', firstDay: '2028-03-01', recipients: [ownerId], consent: true }
    await h.api('report.schedule', tech, body, 403)
    for (const change of [{ consent: false }, { firstDay: '2028-03-29' }, { asset: pump }, { team: 'other' }]) {
      await h.api('report.schedule', owner, { ...body, ...change }, 400)
    }
    assert.equal((await h.submit('report.schedule', owner, body, monthlyForm)).searchParams.get('notice'), 'Saved.')
    const readSchedules = () => h.api('report-schedules', owner)
    const [schedule] = (await readSchedules()).schedules
    assert.equal(schedule.report, body.report)
    assert.match(await page(`${settings}?edit=${schedule.id}`), /Monthly on day 1 00:15/)
    for (const ext of ['pdf', 'csv']) {
      const preview = `/app/report-packs/${schedule.id}.${ext}`
      assert.equal((await h.raw(preview)).status, 303)
      assert.equal((await h.raw(preview, { cookie: tech })).status, 403)
    }
    const preview = dataset(await page(`/app/report-packs/${schedule.id}.csv`))
    assert.deepEqual(preview.metadata.period, { from: '2028-02-01', to: '2028-02-29' })
    assert.match(preview.metadata.freshness, /before month-end/)

    const messages = () => h.mails.filter(mail => mail.subject === 'Gasket report: February maintenance')
    const beforeMidnight = Date.parse('2028-03-01T04:59:00Z')
    await h.scheduled(cron, beforeMidnight)
    assert.equal(messages().length, 0, 'the UTC month has changed, while the site is still in February')
    const first = Date.parse('2028-03-01T05:15:00Z')
    assert.equal((await h.setClockInstant(first)).status, 204)
    const crossingFailure = await recordStop(oven, 'Oven drive failure', '2028-02-29T23:30', '2028-03-01T00:05')
    await recordStop(pump, 'March stop', '2028-03-01T00:00', '2028-03-01T00:12')

    // Replay while the first dispatch holds a durable claim and has yet to submit.
    h.setGenerationHook(async () => {
      h.setGenerationHook(undefined)
      assert.deepEqual((await readSchedules()).deliveries.map(row => [row.occasion, row.state]), [['2028-02', 'unconfirmed']])
      await h.scheduled(cron, first)
      assert.equal(messages().length, 0)
    })
    await h.scheduled(cron, first)
    await h.scheduled(cron, first)
    assert.equal(messages().length, 1)
    const [mail] = messages()
    assert.deepEqual(mail.to, ['owner@example.test'])
    assert.match(mail.text, /Period 2028-02-01 to 2028-02-29; America\/New_York/)
    assert.deepEqual(mail.attachments.map(item => item.filename).sort(), ['dataset.csv', 'report.pdf'])
    const attachment = name => Buffer.from(mail.attachments.find(item => item.filename === name).content, 'base64')
    const csv = dataset(attachment('dataset.csv').toString())
    assert.deepEqual(csv.metadata.period, { from: '2028-02-01', to: '2028-02-29' })
    assert.equal(csv.metadata.zone, zone)
    assert.equal(csv.metadata.scope.site, 'Monthly maintenance plant')
    assert.equal(csv.metadata.scope.recipient, ownerId)
    const { pmCompliance, mttr, mtbf, downtime, pareto, reliability } = csv.data
    assert.deepEqual([pmCompliance.onTime, pmCompliance.denominator, pmCompliance.onTimePercent], [1, 2, 50])
    assert.deepEqual(pmCompliance.occurrences.map(row => [row.schedule, row.work?.id ?? null, row.outcome]), [
      [missedPm.id, null, 'ungenerated'], [complete.id, pmWork, 'on_time'],
    ])
    assert.deepEqual([downtime.minutes, downtime.failures, downtime.excluded.planned], [90, 2, 1])
    assert.deepEqual([mttr.minutes, mttr.sample, mttr.excluded], [47.5, 2, 0])
    assert.deepEqual([mtbf.hours, mtbf.operatingHours, mtbf.failures, mtbf.excluded], [48, 48, 1, 1])
    assert.deepEqual(reliability.failures.map(row => [row.id, row.minutes, row.covered]), [
      [firstFailure.stop, 60, true], [crossingFailure.stop, 35, false],
    ])
    assert.deepEqual(pareto.map(row => [row.asset, row.minutes, row.failures, row.cumulativePercent, row.contributors.map(stop => stop.id)]), [
      [pump, 60, 1, 66.7, [firstFailure.stop]], [oven, 30, 1, 100, [crossingFailure.stop]],
    ])

    const query = 'from=2028-02-01&to=2028-02-29'
    const [performance, repairs, ranking] = await Promise.all(['performance', 'reliability', 'bad-actors'].map(report => h.api(`${report}?${query}`, owner)))
    const withoutLink = ({ sourceUrl: _link, ...row }) => row
    assert.deepEqual({ ...withoutLink(pmCompliance), occurrences: pmCompliance.occurrences.map(withoutLink) }, performance.compliance)
    assert.deepEqual(withoutLink(mttr), repairs.mttr)
    assert.deepEqual(withoutLink(mtbf), repairs.mtbf)
    assert.deepEqual(reliability.assets.map(withoutLink), repairs.assets)
    assert.deepEqual(reliability.failures.map(withoutLink), repairs.failures)
    assert.equal(downtime.minutes, ranking.totals.minutes)
    assert.deepEqual(pareto.map(row => row.minutes), ranking.byAsset.map(row => row.minutes))
    for (const id of ['performance.pm-compliance', 'reliability.mttr', 'reliability.mtbf', 'bad-actors.downtime', 'bad-actors.pareto']) {
      assert.ok(csv.metadata.definitions.find(d => d.id === id && d.version && d.formula), id)
    }

    const links = [
      `/app/performance?${query}`, `/app/reliability?${query}`, `/app/bad-actors?${query}`,
      `/app/work/${pmWork}`, `/app/schedules#schedule-${missedPm.id}`, `/app/assets/${pump}#readings`,
      `/app/work/${firstFailure.work}#downtime`, `/app/work/${crossingFailure.work}#downtime`,
    ]
    for (const path of links) {
      assert.ok(JSON.stringify(csv.data).includes(h.origin + path), path)
      const [route, fragment] = path.split('#')
      const html = await page(route)
      if (fragment) assert.ok(html.includes(`id="${fragment}"`), path)
    }
    assert.equal((await h.raw(`/app/work/${pmWork}`)).status, 303, 'source links still require a session')

    const task = getDocument({ data: new Uint8Array(attachment('report.pdf')), isEvalSupported: false, disableFontFace: true })
    try {
      const pdf = await task.promise, pdfText = [], pdfLinks = new Set()
      for (let n = 1; n <= pdf.numPages; n++) {
        const pdfPage = await pdf.getPage(n)
        pdfText.push(...(await pdfPage.getTextContent()).items.map(item => item.str ?? ''))
        for (const annotation of await pdfPage.getAnnotations()) if (annotation.url) pdfLinks.add(annotation.url)
      }
      const text = pdfText.join(' ')
      for (const value of [
        'Monthly maintenance pack', 'Period: 2028-02-01 to 2028-02-29', 'PM on time: 50% (1 of 2)',
        'Unplanned downtime: 90 min (2 failures)', 'MTTR: 47.5 min (ended failures: 2)',
        'MTBF: 48 h (48 run h; covered failures: 1)', 'P-1 Circulation pump: 60 min; 66.7% cumulative',
        'O-2 Cure oven: 30 min; 100% cumulative', 'Mean time to repair (MTTR)',
      ]) assert.ok(text.includes(value), value)
      for (const path of links) assert.ok(pdfLinks.has(h.origin + path), path)
      assert.doesNotMatch(text, /987654|cents_per_hour/)
    } finally {
      await task.destroy()
    }
    assert.doesNotMatch(attachment('dataset.csv').toString(), /987654|cents_per_hour/)
    const delivered = await readSchedules()
    assert.deepEqual(delivered.deliveries.map(row => [row.occasion, row.state, row.fingerprint]), [['2028-02', 'accepted', csv.fingerprint]])
    assert.equal(delivered.schedules[0].next_day, '2028-04-01')

    await h.api('report.schedule', owner, { ...body, schedule: schedule.id, revision: 1, firstDay: '2028-03-02' })
    await h.scheduled(cron, Date.parse('2028-03-02T05:15:00Z'))
    assert.equal(messages().length, 1, 'changing the day cannot replay the same reporting month')
    assert.equal((await readSchedules()).schedules[0].next_day, '2028-04-02')
    await h.scheduled(cron, Date.parse('2028-05-02T04:15:00Z'))
    assert.equal(messages().length, 2, 'a delayed tick dispatches only the oldest due month')
    const delayed = dataset(Buffer.from(messages()[1].attachments.find(item => item.filename === 'dataset.csv').content, 'base64').toString())
    assert.deepEqual(delayed.metadata.period, { from: '2028-03-01', to: '2028-03-31' })
    assert.equal((await readSchedules()).schedules[0].next_day, '2028-05-02')
    console.log('REPORT-006 monthly pack: local month-end, PDF/CSV source reconciliation, retry and catch-up passed')
  } finally {
    await h.close()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await monthlyMaintenanceJourney()
