import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'

const person = { name: 'Morgan Reed', email: 'synthetic-gasket-restored@example.test', role: 'maintainer' }

export async function joinedMaintainer(h, owner) {
  const { id } = await h.api('access.give', owner, person)
  const cookie = await h.signIn(person.email)
  const { operator } = await (await h.raw('/auth/session', { cookie })).json()
  assert.equal(operator.role, 'member')
  assert.equal((await h.api('me', cookie)).id, id)
  assert.equal((await h.raw('/auth/magic-link', { body: { email: person.email } })).status, 202)
  return { id, cookie, operatorId: operator.id, stale: h.signInToken(person.email) }
}

async function ownerForm(browser, h, cookie, width) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height: 1000 } })
  try {
    await context.addCookies(cookie.split('; ').map(pair => {
      const at = pair.indexOf('=')
      return { name: pair.slice(0, at), value: pair.slice(at + 1), url: h.origin }
    }))
    const page = await context.newPage()
    await page.goto(h.origin + '/app/access')
    const form = page.locator('#give form[action="/app/do/access.give"]')
    await form.locator('[name=name]').fill(person.name)
    await form.locator('[name=email]').fill(person.email)
    await form.locator('[name=role]').selectOption(person.role)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const response = page.waitForResponse(r => r.url() === h.origin + '/app/do/access.give')
    await form.locator('button[type=submit]').click()
    const result = await response
    const body = await result.json()
    console.log('Restored maintainer form', width, result.status(), 'saved', body.saved)
    return result.status()
  } finally { await context.close() }
}

export async function restoredAccess(h, owner, staff) {
  const operator = async () => (await (await h.raw('/auth/operators', { cookie: owner })).json()).find(row => row.id === staff.operatorId)
  const held = await operator()
  assert.deepEqual([held.status, held.needsInvite, held.role], ['inactive', true, 'member'])
  await h.api('me', staff.cookie, undefined, 401)
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] })
  try {
    const desktop = await ownerForm(browser, h, owner, 1440)
    if (desktop === 200) {
      const cancel = await h.raw('/auth/invite/cancel', { cookie: owner, body: { operatorId: staff.operatorId } })
      assert.equal(cancel.status, 200)
    }
    const phone = await ownerForm(browser, h, owner, 390)
    assert.deepEqual([desktop, phone], [200, 200])
    assert.equal((await operator()).status, 'invited')
  } finally { await browser.close() }
}
