import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { localNow } from '../../src/gasket/dates.ts'
import { now, zone } from './clock.mjs'
import { harness } from './harness.mjs'

export async function offlineWorkJourney() {
  const h = await harness()
  let browser
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Offline checklist workshop', timezone: zone })
    const technician = (await h.api('access.give', owner, {
      name: 'Technician', email: 'offline-tech@example.test', role: 'maintainer',
    })).id
    await h.api('access.give', owner, { name: 'Second technician', email: 'offline-peer@example.test', role: 'maintainer' })
    const cookie = await h.signIn('offline-tech@example.test')
    const peer = await h.signIn('offline-peer@example.test')
    const today = (await h.api('me', owner)).today
    const { id: asset } = await h.api('asset.create', owner, { tag: 'GUARD-01', name: 'Main conveyor', location: 'Plant room' })
    await h.api('meter.create', owner, { asset, name: 'Guard clearance', unit: 'mm', kind: 'gauge' })
    const checklist = (await h.api('checklist.create', owner, {
      name: 'Guard and clearance',
      items: [
        'Check guard', 'Guard position | options open, closed',
        'Measure clearance | number mm 1..10 | when step 2 is open | meter Guard clearance',
        'Describe clearance | text | when step 3 is fail', 'Photograph guard | photo',
      ],
    })).id
    const template = (await h.api('template.save', owner, {
      name: 'Offline test procedure', title: 'Guard inspection', instructions: 'Inspect the original guard.', checklist,
    })).id
    const work = (await h.api('workorder.create', owner, {
      asset, due: today, template, assignee: technician,
    })).id
    const other = (await h.api('workorder.create', owner, {
      location: 'Other plant room', due: today, template, title: 'Job still online', assignee: technician,
    })).id
    const api = `work/${work}/offline-checklist`
    const details = `work/${work}`
    const pathname = `/app/work/${work}`
    const cached = `/app/work/offline?work=${work}`
    await h.api(api, undefined, undefined, 401)
    await h.api(api, peer, undefined, 403)
    await h.api(api, owner, undefined, 403)
    const data = await h.api(api, cookie)
    const invalid = await h.api(api, cookie, {
      scope: data.scope, version: data.version, revision: data.revisionId, submissionKey: randomUUID(), 'value-2': '2',
    }, 409)
    assert.equal(invalid.error, 'step_not_applicable', 'the offline write door enforces the pinned procedure')
    const meterAnswer = { scope: data.scope, version: data.version, revision: data.revisionId, 'value-1': 'open', 'value-2': '5' }
    assert.equal((await h.api(api, cookie, { ...meterAnswer, submissionKey: randomUUID() }, 400)).error, 'offline_meter_time_required')
    assert.equal((await h.api(api, cookie, { ...meterAnswer, submissionKey: randomUUID(), 'capturedAt-2': now() + 60_000 }, 400)).error, 'invalid_capturedAt-2')

    browser = await chromium.launch({
      headless: true, ...(process.env.GASKET_CHROMIUM ? { executablePath: process.env.GASKET_CHROMIUM } : {}),
      // Miniflare uses a self-signed loopback certificate. The service worker
      // script is fetched outside the page's navigation certificate override.
      args: ['--no-sandbox', '--ignore-certificate-errors', '--use-mock-keychain', '--password-store=basic'],
    })
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: h.origin })
    const signIn = async value => context.addCookies(value.split('; ').map(pair => {
      const at = pair.indexOf('=')
      return { name: pair.slice(0, at), value: pair.slice(at + 1), url: h.origin }
    }))
    await signIn(cookie)
    let page = await context.newPage()
    await page.goto(pathname)
    await page.getByRole('button', { name: 'Download checklist for offline use' }).click()
    await expect(page.getByText('Downloaded. You can open this checklist without a connection.')).toBeVisible()
    await page.getByRole('link', { name: 'Open offline checklist' }).click()
    await expect(page.getByRole('heading', { name: 'Guard and clearance, revision 1' })).toBeVisible()
    assert.ok(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))

    // Editing the master leaves the downloaded and issued checklist pinned.
    await h.api('checklist.revise', owner, { checklist, items: ['New checklist master'], note: 'Future jobs use this' })
    await context.setOffline(true)
    await expect(page.getByRole('status')).toContainText('Offline')
    await expect(page.getByText('Measure clearance', { exact: true })).toBeHidden()
    await page.locator('[name=outcome-0]').selectOption('pass')
    await page.locator('[name=value-1]').selectOption('open')
    await expect(page.getByText('Measure clearance', { exact: true })).toBeVisible()
    await page.getByLabel('Reading (mm)').fill('10')
    await expect(page.getByText('Describe clearance', { exact: true })).toBeHidden()
    const capturedAt = now() - 30 * 60_000
    await page.clock.setFixedTime(new Date(capturedAt))
    await page.getByLabel('Reading (mm)').fill('10.000001')
    await expect(page.getByText('Describe clearance', { exact: true })).toBeVisible()
    await page.locator('[name=value-3]').fill('Clearance above upper limit')
    await page.locator('[name=note-3]').fill('Recheck once the guard is adjusted')
    await expect(page.getByRole('status')).toContainText('Draft saved on this device')
    await page.reload()
    await expect(page.locator('[name=note-3]')).toHaveValue('Recheck once the guard is adjusted')
    await page.getByRole('button', { name: 'Save results' }).click()
    await expect(page.getByRole('status')).toContainText('Waiting to sync')
    await page.close()
    page = await context.newPage()
    await page.goto(pathname)
    await expect(page.locator('[name=value-3]')).toHaveValue('Clearance above upper limit')
    await expect(page.getByRole('status')).toContainText('Waiting to sync')
    await page.getByRole('link', { name: 'Offline jobs' }).click()
    await expect(page.getByRole('link', { name: /Guard inspection/ })).toBeVisible()
    await page.getByRole('link', { name: /Guard inspection/ }).click()
    await expect(page.locator('[name=note-3]')).toHaveValue('Recheck once the guard is adjusted')
    assert.ok((await h.api(details, cookie)).items.every(item => !item.result), 'offline edits have no server effects before reconnect')

    // Drop the first response after the public endpoint commits, then send the
    // unchanged outbox entry again on reload.
    let firstPayload, accepted, replayed
    await context.route('**/api/gasket/' + api, async route => {
      if (route.request().method() !== 'POST') return route.continue()
      const response = await route.fetch()
      if (!firstPayload) {
        firstPayload = route.request().postDataJSON()
        accepted = await response.json()
        await route.abort()
      } else {
        replayed = await response.json()
        await route.fulfill({ response })
      }
    })
    await context.setOffline(false)
    await expect(page.getByRole('status')).toContainText('Sync not confirmed')
    assert.deepEqual(accepted, { id: work, version: data.version + 1, replayed: false })
    assert.equal(firstPayload['capturedAt-2'], capturedAt, 'the persisted draft keeps the time the value was recorded')
    await page.reload()
    await expect(page.getByRole('status')).toHaveText('Synced')
    assert.deepEqual(replayed, { ...accepted, replayed: true })
    const server = await h.api(details, cookie)
    assert.equal(server.version, data.version + 1)
    assert.deepEqual(server.items.slice(0, 4).map(item => [item.result.outcome, item.result.value, item.result.note]), [
      ['pass', null, null], ['pass', 'open', null], ['fail', '10.000001', null],
      ['pass', 'Clearance above upper limit', 'Recheck once the guard is adjusted'],
    ])
    assert.deepEqual(server.readings.map(({ value, taken_on, meter }) => [value, taken_on, meter]), [
      ['10.000001', localNow(zone, capturedAt), 'Guard clearance'],
    ], 'a lost response replays without creating a second meter reading or replacing its site-local capture time')
    assert.equal((await h.api('workorder.submit', cookie, { workOrder: work, version: server.version }, 409)).error, 'not_ready_for_review')
    const audit = await h.api('audit?action=workorder.results', owner)
    assert.equal(audit.rows.length, 1)
    assert.equal(JSON.parse(audit.rows[0].detail).door, 'sync')
    assert.equal((await h.api(api, cookie, { ...firstPayload, 'note-3': 'changed retry' }, 409)).error, 'idempotency_key_conflict')
    await context.unroute('**/api/gasket/' + api)

    await context.setOffline(true)
    await page.locator('[name=note-3]').fill('Local follow-up for the next shift')
    await page.getByRole('button', { name: 'Save results' }).click()
    await expect(page.getByRole('status')).toContainText('Waiting to sync')
    await h.api('workorder.results', cookie, {
      workOrder: work, version: server.version, 'value-3': 'Updated from another session', 'note-3': 'Server note',
    })
    await context.setOffline(false)
    await expect(page.getByRole('status')).toContainText('Sync conflict')
    await page.reload()
    await expect(page.getByRole('status')).toContainText('Sync conflict')
    await expect(page.locator('[name=note-3]')).toHaveValue('Local follow-up for the next shift')
    const afterConflict = await h.api(details, cookie)
    assert.equal(afterConflict.items[3].result.note, 'Server note')

    // A note on an already-recorded meter answer does not create a new sample.
    await h.api(api, cookie, {
      scope: data.scope, version: afterConflict.version, revision: data.revisionId, submissionKey: randomUUID(),
      'value-2': '10.000001', 'note-2': 'Verified against site log',
    })
    const afterNote = await h.api(details, cookie)
    assert.equal(afterNote.items[2].result.note, 'Verified against site log')
    assert.deepEqual(afterNote.readings, server.readings)

    // A meter-only procedure is downloadable, and a conflicting server counter
    // reading refuses the whole queued operation while preserving its draft.
    const { id: counter } = await h.api('meter.create', owner, { asset, name: 'Run hours', unit: 'h', kind: 'counter' })
    const { id: counterChecklist } = await h.api('checklist.create', owner, { name: 'Counter check', items: ['Run hours | number h | meter Run hours'] })
    const { id: counterTemplate } = await h.api('template.save', owner, { name: 'Run hours', title: 'Check run hours', checklist: counterChecklist })
    const { id: counterWork } = await h.api('workorder.create', owner, { asset, due: today, template: counterTemplate, assignee: technician })
    await page.goto('/app/work/' + counterWork)
    await page.getByRole('button', { name: 'Download checklist for offline use' }).click()
    await expect(page.getByText('Downloaded. You can open this checklist without a connection.')).toBeVisible()
    await page.getByRole('link', { name: 'Open offline checklist' }).click()
    await context.setOffline(true)
    const counterCapturedAt = now() - 20 * 60_000
    await page.clock.setFixedTime(new Date(counterCapturedAt))
    await page.getByLabel('Reading (h)').fill('55')
    await page.getByRole('button', { name: 'Save results' }).click()
    await expect(page.getByRole('status')).toContainText('Waiting to sync')
    await h.api('meter.feed', owner, { meter: counter, value: '60', takenOn: localNow(zone, counterCapturedAt - 60_000), source: 'Test feed' })
    await context.setOffline(false)
    await expect(page.getByRole('status')).toContainText('reading disagrees with the server meter history')
    await page.reload()
    await expect(page.getByLabel('Reading (h)')).toHaveValue('55')
    const counterOrder = await h.api('work/' + counterWork, cookie)
    assert.equal(counterOrder.items[0].result, null)
    assert.deepEqual(counterOrder.readings, [])

    // A different signed-in person using the browser cannot read the device's
    // prior member scope online or after going offline.
    await signIn(peer)
    await page.goto(cached)
    await expect(page.getByRole('status')).toHaveText('This job is not downloaded on this device.')
    await context.setOffline(true)
    await page.reload()
    await expect(page.getByRole('status')).toHaveText('This job is not downloaded on this device.')
    await page.goto(`/app/work/${other}`)
    await expect(page.getByRole('status')).toHaveText('This job is not downloaded on this device.')

    await context.setOffline(false)
    await signIn(cookie)
    await page.goto(cached)
    await expect(page.locator('[name=note-3]')).toHaveValue('Local follow-up for the next shift')
    const signout = await context.newPage()
    await signout.goto('/app')
    await Promise.all([
      signout.waitForURL('**/signin'),
      signout.evaluate(() => {
        const form = document.createElement('form')
        form.method = 'POST'
        form.action = '/auth/signout'
        document.body.append(form)
        form.submit()
      }),
    ])
    await expect(page.locator('[name=note-3]')).toHaveCount(0)
    await signIn(await h.signIn('offline-tech@example.test'))
    await page.goto(cached)
    await expect(page.getByRole('status')).toHaveText('This job is not downloaded on this device.')
  } finally {
    await browser?.close()
    await h.close()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await offlineWorkJourney()
  console.log('Offline work checklist journey passed')
}
