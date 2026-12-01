import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { addDays, today } from '../../src/gasket/dates.ts'
import { now, zone } from './clock.mjs'
import { harness } from './harness.mjs'

export async function workBulkBrowserJourney() {
  const h = await harness()
  let browser
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Bulk work workshop', timezone: zone })
    const member = async (role, name) => {
      const email = `${role}@example.test`
      const { id } = await h.api('access.give', owner, { name, email, role })
      return { id, cookie: await h.signIn(email) }
    }
    const lead = await member('lead', 'Mara Chen')
    const tech = await member('maintainer', 'Luis Ortega')
    const work = id => h.api(`work/${id}`, lead.cookie)
    const day = today(zone, now()), newDue = addDays(day, 6), concurrentDue = addDays(day, 4)
    const { id: asset } = await h.api('asset.create', lead.cookie, { tag: 'BULK-01', name: 'Press 3', location: 'Line 1' })
    const { id: checklist } = await h.api('checklist.create', lead.cookie, { name: 'Press check', items: ['Check belt tension'] })
    const { id: schedule } = await h.api('schedule.create', lead.cookie, { asset, checklist, title: 'Monthly press check', everyDays: 30, firstDue: day, assignee: tech.id })
    const pm = (await h.api('workorders.generate', lead.cookie, {})).created.find(row => row.schedule === schedule).id
    const { followUp } = await h.api('finding.record', tech.cookie, { workOrder: pm, severity: 'medium', text: 'Belt needs adjustment', followUp: true, followUpDue: addDays(day, 2) })
    const { id: corrective } = await h.api('workorder.create', lead.cookie, { asset, title: 'Inspect the guard', due: day, assignee: tech.id })
    const number = async id => `WO-${String((await work(id)).number).padStart(4, '0')}`
    const [pmNumber, correctiveNumber, followUpNumber] = await Promise.all([number(pm), number(corrective), number(followUp)])
    const snapshot = async id => {
      const { due_date, version, assignee_id, status } = await work(id)
      return { due_date, version, assignee_id, status }
    }
    const selection = `${pm}:${(await work(pm)).version}`
    const payload = () => new URLSearchParams({ selection, action: 'reschedule', due: newDue, returnTo: '/app' })
    for (const path of ['/app/work/bulk-preview', '/app/work/bulk-apply']) {
      assert.equal((await h.raw(path, { cookie: tech.cookie, form: payload(), headers: { accept: 'application/json' } })).status, 403)
      assert.equal((await h.raw(path, { cookie: lead.cookie, form: payload(), headers: { 'x-gasket-site': 'unknown' } })).status, 404)
    }
    assert.doesNotMatch(await (await h.raw('/app', { cookie: tech.cookie })).text(), /name="selection"|Preview changes/)

    browser = await chromium.launch({ headless: true, ...(process.env.GASKET_CHROMIUM ? { executablePath: process.env.GASKET_CHROMIUM } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] })
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 900 } })
    await context.addCookies(lead.cookie.split('; ').map(pair => {
      const at = pair.indexOf('=')
      return { name: pair.slice(0, at), value: pair.slice(at + 1), url: h.origin }
    }))
    const page = await context.newPage()
    const preview = async (numbers, action, enterValue) => {
      const button = page.getByRole('button', { name: 'Preview changes' })
      await expect(button).toBeDisabled()
      for (const number of numbers) await page.getByRole('checkbox', { name: new RegExp(`^Select ${number} `) }).check()
      await page.getByLabel('Bulk action').selectOption(action)
      await enterValue()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await button.click()
      await expect(page.getByRole('heading', { name: 'Preview bulk changes' })).toBeVisible()
      await expect(page.getByRole('status')).toContainText('No work orders have been changed.')
    }
    const row = number => page.getByRole('row').filter({ has: page.getByRole('link', { name: number, exact: true }) })
    const confirm = async () => {
      await page.getByRole('button', { name: 'Confirm changes' }).click()
      await expect(page.getByRole('heading', { name: 'Bulk changes results' })).toBeVisible()
    }

    const before = await Promise.all([snapshot(pm), snapshot(corrective), snapshot(followUp)])
    assert.equal((await page.goto(h.origin + '/app')).status(), 200)
    await preview([pmNumber, correctiveNumber], 'reschedule', () => page.getByLabel('New due date').fill(newDue))
    await expect(row(pmNumber)).toContainText('Preventive schedule "Monthly press check" keeps its cadence')
    await expect(row(pmNumber)).toContainText(`Follow-up ${followUpNumber} stays open`)
    await expect(row(correctiveNumber)).toContainText('Would change')
    assert.deepEqual(await Promise.all([snapshot(pm), snapshot(corrective), snapshot(followUp)]), before)

    // Another lead action changes this row after its browser preview was rendered.
    await h.api('workorders.bulk', lead.cookie, { workOrder: [corrective], version: [String(before[1].version)], action: 'reschedule', due: concurrentDue })
    await confirm()
    await expect(page.getByRole('status')).toHaveText('1 of 2 work orders changed.')
    await expect(row(pmNumber).getByText('Changed', { exact: true })).toBeVisible()
    await expect(row(correctiveNumber)).toContainText('Stale.')
    assert.deepEqual([(await work(pm)).due_date, (await work(corrective)).due_date], [newDue, concurrentDue])

    // The PM and corrective work are now future-dated, so use the All open list.
    await page.getByRole('link', { name: 'Back to Work' }).click()
    await page.getByRole('link', { name: 'All open', exact: true }).click()
    await preview([pmNumber, correctiveNumber], 'assign', () => page.getByLabel('Assignee').selectOption(lead.id))
    await expect(page.getByText('Assign to Mara Chen')).toBeVisible()
    assert.deepEqual([(await work(pm)).assignee_id, (await work(corrective)).assignee_id], [tech.id, tech.id])
    await confirm()
    await expect(page.getByRole('status')).toHaveText('2 of 2 work orders changed.')
    assert.deepEqual([(await work(pm)).assignee_id, (await work(corrective)).assignee_id], [lead.id, lead.id])

    await page.getByRole('link', { name: 'Back to Work' }).click()
    assert.equal(new URL(page.url()).searchParams.get('state'), 'open')
    const reason = 'Production line retired'
    await preview([pmNumber, correctiveNumber], 'cancel', () => page.getByLabel('Cancellation reason').fill(reason))
    await expect(row(pmNumber)).toContainText(`stays due ${day} until a lead skips`)
    assert.equal((await work(pm)).status, before[0].status)
    await confirm()
    await expect(page.getByRole('status')).toHaveText('2 of 2 work orders changed.')
    const cancelled = await work(pm)
    assert.equal(cancelled.status, 'cancelled')
    assert.ok(cancelled.control.some(entry => entry.action === 'workorder.cancel' && entry.reason === reason))
    assert.equal((await work(corrective)).status, 'cancelled')
    assert.deepEqual(await snapshot(followUp), before[2])
    const pmSchedule = (await h.api('schedules', lead.cookie)).find(row => row.id === schedule)
    assert.deepEqual([pmSchedule.next_due_date, pmSchedule.open_work], [day, null])
  } finally {
    await browser?.close()
    await h.close()
  }
}
