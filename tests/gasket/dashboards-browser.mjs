import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { harness } from './harness.mjs'

const PATH = '/app/dashboards'

export async function dashboardsJourney() {
  const from = '2026-06-11', to = '2026-06-12', outside = '2026-06-10'
  const h = await harness({ clockInstant: Date.parse(`${to}T12:00:00Z`) })
  try {
    const owner = await h.owner()
    const fields = { name: 'June maintenance review', from, to }
    assert.equal((await h.api('dashboard.save', owner, fields, 409)).error, 'site_not_set_up')
    await h.api('site.configure', owner, { name: 'Bakery', timezone: 'UTC' })
    const plannedSite = (await h.api('site.create', owner, { name: 'Planned bakery', timezone: 'UTC' })).id
    const invite = async (name, role) => {
      const email = `${name.toLowerCase()}@example.test`
      const { id } = await h.api('access.give', owner, { email, name, role })
      return { id, cookie: await h.signIn(email) }
    }
    const lead = await invite('Lee', 'lead')
    const technician = await invite('Max', 'maintainer')
    const supervisor = await invite('Sofia', 'supervisor')
    const write = (action, data) => h.api(action, lead.cookie, data)
    const asset = async (tag, name, level, parent) => (await write('asset.create', {
      tag, name, level, location: 'Bakery', ...(parent ? { parent } : {}),
    })).id
    const oven = await asset('OVEN', 'Tunnel oven', 'machine')
    const burner = await asset('BURNER', 'Oven burner', 'component', oven)
    const mixer = await asset('MIXER', 'Dough mixer', 'machine')
    const { id: checklist } = await write('checklist.create', { name: 'Burner inspection', items: ['Inspect flame'] })
    const schedule = async (title, firstDue) => (await write('schedule.create', {
      asset: oven, checklist, title, firstDue, everyDays: 30, assignee: technician.id,
    })).id
    const onTime = await schedule('Inspect oven on Friday', to)
    const late = await schedule('Inspect oven on Thursday', from)
    await schedule('Inspect oven before the reporting period', outside)
    const { created } = await write('workorders.generate', {})
    const doWork = (action, data) => h.api(action, technician.cookie, data)
    for (const id of [onTime, late]) {
      const workOrder = created.find(row => row.schedule === id).id
      await doWork('workorder.results', { workOrder, outcome: ['pass'], note: [''] })
      const { version } = await h.api(`work/${workOrder}`, technician.cookie)
      await doWork('workorder.submit', { workOrder, version })
    }
    const repair = async (asset, title) => (await write('workorder.create', {
      asset, title, due: to, assignee: technician.id,
    })).id
    const ovenWork = await repair(oven, 'Restart the oven')
    const burnerWork = await repair(burner, 'Repair the burner')
    const mixerWork = await repair(mixer, 'Unjam the mixer')
    const stop = async (workOrder, startedOn, endedOn, planned = false) => {
      await doWork('downtime.start', { workOrder, startedOn, reason: 'Stopped for repair', planned })
      await doWork('downtime.end', { workOrder, endedOn })
    }
    // The selected days keep 40 oven minutes, 30 burner minutes after overlap,
    // and 90 mixer minutes. The fully out-of-period and planned stops contribute zero.
    await stop(ovenWork, `${outside}T23:30`, `${from}T00:40`)
    await stop(burnerWork, `${from}T00:20`, `${from}T01:10`)
    await stop(mixerWork, `${outside}T08:00`, `${outside}T10:00`)
    await stop(mixerWork, `${to}T08:00`, `${to}T09:30`)
    await stop(mixerWork, `${to}T10:00`, `${to}T11:00`, true)

    const browser = await chromium.launch({
      executablePath: process.env.GASKET_CHROMIUM || process.env.CHROMIUM_PATH || undefined,
      args: ['--no-sandbox'],
    })
    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } })
      const page = await context.newPage()
      const useCookie = async cookie => {
        await context.clearCookies()
        await context.addCookies(cookie.split('; ').map(pair => {
          const equals = pair.indexOf('=')
          return { name: pair.slice(0, equals), value: pair.slice(equals + 1), url: h.origin }
        }))
      }
      await useCookie(lead.cookie)
      await page.goto(h.origin + '/app')
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Maintenance dashboards' }).click()
      await page.getByLabel('From', { exact: true }).fill(from)
      await page.getByLabel('To', { exact: true }).fill(to)
      await page.getByRole('button', { name: 'Show date range' }).click()
      const { name } = fields
      await page.getByLabel('Dashboard name').fill(name)
      await page.getByRole('button', { name: 'Save dashboard' }).click()
      await page.waitForURL(new RegExp(`${PATH}/[a-f0-9-]+\\?notice=`))
      const savedPath = new URL(page.url()).pathname

      await page.reload()
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
      await page.goto(h.origin + PATH)
      await page.getByRole('link', { name, exact: true }).click()
      assert.equal(new URL(page.url()).pathname, savedPath)
      await expect(page.locator('.gk-lede')).toHaveText('Bakery · Jun 11, 2026 to Jun 12, 2026')
      const pm = page.locator('#dashboard-pm')
      await expect(pm).toContainText('50.0% on time · 1 of 2 preventive occurrences')
      await expect(pm.locator('progress')).toHaveCount(2)
      for (const label of ['On time', 'Other counted outcomes']) {
        const bar = pm.getByRole('listitem').filter({ hasText: label }).locator('progress')
        await expect(bar).toHaveAttribute('max', '2')
        await expect(bar).toHaveAttribute('value', '1')
      }
      const downtime = page.locator('#dashboard-downtime')
      await expect(downtime).toContainText('160 min · 3 failure stops')
      for (const [label, minutes] of [['MIXER Dough mixer', 90], ['OVEN Tunnel oven', 40], ['BURNER Oven burner', 30]]) {
        await expect(downtime.getByRole('listitem').filter({ hasText: label }).locator('progress')).toHaveAttribute('value', String(minutes))
      }
      await page.setViewportSize({ width: 390, height: 900 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)

      await pm.getByRole('link', { name: 'View PM occurrences and work orders' }).click()
      const lateWork = created.find(row => row.schedule === late).id
      const task = page.getByRole('region', { name: 'What needs doing', exact: true })
      await page.locator(`#compliance a[href="/app/work/${lateWork}"]`).click()
      await expect(page).toHaveURL(`${h.origin}/app/work/${lateWork}`)
      await expect(task.getByText('Inspect oven on Thursday', { exact: true })).toBeVisible()
      await page.goto(h.origin + savedPath)
      await downtime.getByRole('link', { name: 'View downtime contributors and work orders' }).click()
      const burnerRow = page.locator('#by-asset tr').filter({ hasText: 'BURNER Oven burner' })
      await burnerRow.locator('summary').click()
      await expect(burnerRow).toContainText('30 min (20 duplicate min not counted)')
      await burnerRow.locator(`a[href="/app/work/${burnerWork}"]`).click()
      await expect(page).toHaveURL(`${h.origin}/app/work/${burnerWork}`)
      await expect(task.getByText('Repair the burner', { exact: true })).toBeVisible()

      await stop(mixerWork, `${to}T11:15`, `${to}T11:30`)
      await page.goto(h.origin + savedPath)
      await expect(downtime).toContainText('175 min · 4 failure stops')

      await useCookie(owner)
      assert.equal((await page.goto(h.origin + savedPath)).status(), 404, 'saved dashboards belong to their author')
      await page.goto(h.origin + PATH)
      await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0)
      const selectedSite = { cookie: owner, headers: { 'x-gasket-site': plannedSite } }
      for (const path of [PATH, savedPath]) {
        assert.equal((await h.raw(path, selectedSite)).status, 409)
      }
      assert.equal((await h.raw('/api/gasket/dashboard.save', { ...selectedSite, body: fields })).status, 409)
      assert.equal((await h.raw(`${savedPath}?site=Planned+bakery`, { cookie: lead.cookie })).status, 404)
      await useCookie(technician.cookie)
      for (const path of [PATH, savedPath]) {
        assert.equal((await page.goto(h.origin + path)).status(), 403)
        await expect(page.getByRole('heading', { name, exact: true })).toHaveCount(0)
      }
      await h.api('dashboard.save', technician.cookie, fields, 403)
      await h.api('dashboard.save', lead.cookie, { name, from: to, to: from }, 400)
      await h.api('access.role', owner, { member: lead.id, role: 'maintainer' })
      await useCookie(lead.cookie)
      assert.equal((await page.goto(h.origin + savedPath)).status(), 403, 'reopening checks current report access')
      assert.equal((await h.raw(savedPath)).status, 303, 'signed-out requests go to sign-in')
    } finally {
      await browser.close()
    }

    const personal = await h.submit('dashboard.save', supervisor.cookie, { ...fields, name: 'Sofia’s personal dashboard' }, `${PATH}/{id}`)
    assert.equal(personal.searchParams.get('notice'), 'Saved.')
    const personalId = personal.pathname.split('/').at(-1)
    await h.api('access.end', owner, { member: supervisor.id })
    const preview = await h.api(`record-erasure-preview?kind=user&id=${supervisor.id}`, owner)
    assert.equal(preview.eligible, true, JSON.stringify(preview.blockers))
    assert.equal(preview.dependencies.gk_maintenance_dashboards, 1)
    assert.equal(preview.dependencies.gk_form_saves, 1)
    const { result } = await h.api('record.erase', owner, { kind: 'user', id: supervisor.id, token: preview.token, confirm: true })
    assert.equal(result.removed.gk_maintenance_dashboards, 1)
    assert.equal(result.removed.gk_form_saves, 1)
    const retained = (await h.api('audit?action=dashboard.save', owner)).rows.find(row => row.subject === personalId)
    assert.equal(retained.actor_name, 'Erased user')
    assert.equal(retained.detail, '{}')
  } finally {
    await h.close()
  }
}

if (import.meta.main) {
  await dashboardsJourney()
  console.log('REPORT-007 saved maintenance dashboards passed')
}
