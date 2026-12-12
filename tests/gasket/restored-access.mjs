import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { chromium } from '@playwright/test'

const person = { name: 'Morgan Reed', email: 'synthetic-gasket-restored@example.test', role: 'maintainer' }

const membership = async (h, owner, id) => (await h.api('sites/primary', owner)).members.find(row => row.member_id === id)
const operators = async (h, owner) => (await h.raw('/auth/operators', { cookie: owner })).json()
const browserForAccess = () => chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] })

export async function joinedMaintainer(h, owner) {
  const { id } = await h.api('access.give', owner, person)
  const cookie = await h.signIn(person.email)
  const { operator } = await (await h.raw('/auth/session', { cookie })).json()
  assert.equal(operator.role, 'member')
  assert.equal((await h.api('me', cookie)).id, id)
  assert.equal((await h.raw('/auth/magic-link', { body: { email: person.email } })).status, 202)
  const stale = h.signInToken(person.email)
  assert.ok(stale)
  assert.equal((await h.raw('/auth/confirm?token=' + stale)).status, 200)
  const scope = await membership(h, owner, id)
  assert.equal(scope.status, 'active')
  return { id, cookie, operatorId: operator.id, scope, stale }
}

async function ownerForm(browser, h, cookie, width, handoff = false) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height: 1000 } })
  try {
    await context.addCookies(cookie.split('; ').map(pair => {
      const at = pair.indexOf('=')
      return { name: pair.slice(0, at), value: pair.slice(at + 1), url: h.origin }
    }))
    const page = await context.newPage()
    await page.goto(h.origin + '/app/access')
    const row = page.locator('tr').filter({ hasText: person.email })
    const reinvite = row.locator('form:has(input[name=reinvite])')
    assert.equal(await reinvite.count(), 1)
    const form = page.locator('#give form[action="/app/do/access.give"]')
    const useRow = handoff && width === 390
    if (!useRow) {
      await form.locator('[name=name]').fill(person.name)
      await form.locator('[name=email]').fill(person.email)
      await form.locator('[name=role]').selectOption(person.role)
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    // The delivered form navigates immediately. Read its durable receipt,
    // since Chromium discards the fetch body when the document is replaced.
    const submitted = useRow ? reinvite : form
    const pictures = process.env.GASKET_RECOVERY_SCREENSHOTS
    if (pictures && !handoff) await page.screenshot({ path: `${pictures}/access-held-${width}.png`, fullPage: true })
    const save = await submitted.locator('[name=__gk_save]').inputValue()
    const [result] = await Promise.all([
      page.waitForResponse(r => r.url() === h.origin + '/app/do/access.give' && r.request().method() === 'POST'),
      submitted.locator('button[type=submit]').click(),
    ])
    assert.equal(result.status(), 200)
    const path = '/app/save-receipts/' + save
    const receipt = await (await h.raw(path, { cookie, headers: { accept: 'application/json' } })).json()
    assert.deepEqual([receipt.id, receipt.action, receipt.state, receipt.destination], [save, 'access.give', 'saved', '/app/access'])
    console.log('Restored maintainer form', width, result.status(), receipt.state, handoff ? 'owner handoff' : 'captured mail')
    if (!handoff) {
      await page.waitForURL(url => url.pathname === '/app/access' && url.searchParams.has('notice'))
      assert.equal(await reinvite.count(), 0)
      const token = h.signInToken(person.email)
      assert.ok(token && !page.url().includes(token) && !(await page.content()).includes(token))
      if (pictures) await page.screenshot({ path: `${pictures}/access-invited-${width}.png`, fullPage: true })
      return token
    }
    const body = await result.json()
    assert.equal(body.saved, true)
    assert.equal(body.receipt, path)
    const input = page.locator('main input[readonly]')
    const link = new URL(await input.inputValue())
    const token = link.searchParams.get('token')
    assert.ok(token && link.origin === h.origin && link.pathname === '/auth/confirm')
    assert.ok(!page.url().includes(token))
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    // Only the synthetic layout leaves the browser. Mask the entire one-use field.
    if (pictures) await page.screenshot({ path: `${pictures}/access-handoff-${width}.png`, mask: [input] })
    assert.match(result.headers()['cache-control'], /no-store/)
    for (const path of [body.receipt, '/app/access', '/api/gasket/audit', '/auth/operators']) {
      const response = await h.raw(path, { cookie })
      assert.equal(response.status, 200)
      assert.ok(!(await response.text()).includes(token))
    }
    return token
  } finally { await context.close() }
}

async function unusable(h, token) {
  assert.ok(token)
  for (const method of ['GET', 'HEAD']) assert.equal((await h.raw('/auth/confirm?token=' + token, { method })).status, 400)
  assert.equal((await h.raw('/auth/confirm', { body: { token } })).status, 400)
}

async function accept(h, owner, staff, token) {
  assert.ok(token)
  const pending = (await operators(h, owner)).find(row => row.id === staff.operatorId)
  assert.deepEqual([pending.status, pending.role], ['invited', 'member'])
  assert.equal((await h.raw('/auth/confirm?token=' + token)).status, 200)
  await h.api('me', staff.cookie, undefined, 401)
  const response = await h.raw('/auth/confirm', { body: { token } })
  assert.equal(response.status, 303)
  const cookie = response.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
  const { operator } = await (await h.raw('/auth/session', { cookie })).json()
  assert.deepEqual([operator.id, operator.role, operator.status], [staff.operatorId, 'member', 'active'])
  const me = await h.api('me', cookie)
  assert.deepEqual([me.id, me.role, me.name], [staff.id, person.role, person.name])
  assert.deepEqual(await membership(h, owner, staff.id), staff.scope)
  await unusable(h, token)
  await unusable(h, staff.stale)
  await h.api('me', staff.cookie, undefined, 401)
  return cookie
}

export async function restoredAccess(h, owner, staff, asset) {
  const operator = async () => (await operators(h, owner)).find(row => row.id === staff.operatorId)
  const { operatorId, id: member } = staff
  const held = await operator()
  assert.deepEqual([held.status, held.needsInvite, held.role], ['inactive', true, 'member'])
  await h.api('me', staff.cookie, undefined, 401)
  await unusable(h, staff.stale)
  const before = h.mails.length
  const magic = () => h.raw('/auth/magic-link', { body: { email: person.email } })
  assert.equal((await magic()).status, 202)
  await h.api('access.give', owner, { ...person, role: 'lead' }, 409)
  assert.equal((await h.raw('/auth/operator/status', { cookie: owner, body: { operatorId, status: 'active' } })).status, 409)
  assert.deepEqual(await operator(), held)
  assert.equal(h.mails.length, before)
  const browser = await browserForAccess()
  let fresh
  try {
    const cancelled = await ownerForm(browser, h, owner, 1440)
    assert.equal((await operator()).status, 'invited')
    assert.equal((await magic()).status, 202)
    assert.equal(h.mails.length, before + 1)
    assert.equal((await h.raw('/auth/invite/cancel', { cookie: owner, body: { operatorId } })).status, 200)
    assert.equal((await operator()).needsInvite, true)
    await unusable(h, cancelled)
    // Inspect the enhanced response itself without a navigating document.
    const response = await h.raw('/app/do/access.give', { cookie: owner, form: new URLSearchParams(person), headers: { accept: 'application/json' } })
    assert.equal(response.status, 200)
    const body = await response.json()
    const superseded = h.signInToken(person.email)
    assert.equal(body.saved, true)
    assert.ok(!body.inviteUrl && !JSON.stringify(body).includes(superseded))
    assert.equal((await h.raw('/auth/invite/cancel', { cookie: owner, body: { operatorId } })).status, 200)
    fresh = await ownerForm(browser, h, owner, 390)
    assert.equal(h.mails.length, before + 3)
    await unusable(h, superseded)
    await unusable(h, cancelled)
  } finally { await browser.close() }
  const cookie = await accept(h, owner, staff, fresh)
  await h.api('access.give', owner, person, 409)
  const work = await h.api('workorder.create', cookie, { asset, title: 'Inspect pump alignment', due: (await h.api('me', cookie)).today, assignee: member })
  assert.equal((await h.api('work/' + work.id, cookie)).assignee_id, member)
  await h.api('asset.create', cookie, { tag: 'UNAUTHORIZED', name: 'Pump', location: 'Plant' }, 403)
  await h.api('access.role', cookie, { member, role: 'lead' }, 403)
  assert.equal((await h.raw('/auth/operator/role', { cookie, body: { operatorId, role: 'admin' } })).status, 403)
  await h.api('access.role', owner, { member, role: 'supervisor' })
  assert.equal((await h.api('me', cookie)).role, 'supervisor')
  await h.api('access.role', owner, { member, role: 'maintainer' })
  assert.equal((await h.raw('/auth/operator/status', { cookie: owner, body: { operatorId, status: 'inactive' } })).status, 200)
  assert.equal((await operator()).needsInvite, false)
  await h.api('access.give', owner, person, 409)
  await h.api('me', cookie, undefined, 401)
  assert.equal((await operator()).status, 'inactive')
  console.log('Fresh acceptance retained both identities and site scope, allowed work, refused promotion, replay and suspended access')
}

// Reuse the other clean restore. Keep the destination owner's actual session
// while restarting that Worker without a mail sender.
export async function mailOffAccess(installation, vars, staff) {
  const ready = await harness({ installation, vars })
  let owner
  try {
    owner = await ready.signIn(vars.OWNER_EMAIL)
    assert.equal((await ready.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
  } finally { await ready.close() }
  const h = await harness({ installation, vars, bindings: { MAIL_PROVIDER: 'none', MAIL_FROM: '', MAIL_API_KEY: '' } })
  try {
    assert.equal((await h.raw('/api/gasket/access.give', { body: person })).status, 401)
    const browser = await browserForAccess()
    let token
    try {
      const first = await ownerForm(browser, h, owner, 1440, true)
      assert.equal((await h.raw('/auth/invite/cancel', { cookie: owner, body: { operatorId: staff.operatorId } })).status, 200)
      token = await ownerForm(browser, h, owner, 390, true)
      await unusable(h, first)
    } finally { await browser.close() }
    const cookie = await accept(h, owner, staff, token)
    const supervisor = (await h.api('members', owner)).find(row => row.role === 'supervisor')
    const fields = { name: supervisor.name, email: supervisor.email, role: supervisor.role }
    await h.api('access.give', cookie, fields, 403)
    const submit = signed => h.raw('/app/do/access.give', { cookie: signed, form: new URLSearchParams(fields), headers: { referer: h.origin + '/app/access' } })
    assert.equal((await submit(cookie)).status, 403)
    const native = await submit(owner)
    assert.equal(native.status, 200)
    const link = (await native.text()).match(/value="(https:[^"]+\/auth\/confirm\?token=[^"]+)"/)?.[1]
    assert.ok(link)
    const pending = new URL(link).searchParams.get('token')
    assert.equal((await h.raw('/auth/confirm?token=' + pending)).status, 200)
    await h.api('access.end', owner, { member: supervisor.id })
    await unusable(h, pending)
    await h.api('access.give', owner, fields, 409)
    assert.equal((await membership(h, owner, supervisor.id)).status, 'ended')
    // A new cancelled invitation has the same native marker but no archived grant.
    const later = { ...person, email: 'synthetic-gasket-later@example.test' }
    await h.api('access.give', owner, later)
    const invited = (await operators(h, owner)).find(row => row.email === later.email)
    assert.equal((await h.raw('/auth/invite/cancel', { cookie: owner, body: { operatorId: invited.id } })).status, 200)
    await h.api('access.give', owner, later, 409)
    assert.equal(h.mails.length, 0)
    console.log('Mail off: owner-only handoff, End access invalidated the pending link, new cancelled grant refused, zero mail requests')
  } finally { await h.close() }
}
