import assert from 'node:assert/strict'
import { join } from 'node:path'

const gate = '/__dev/key'
function entryFor(ready, demo) {
  const entry = new URL(ready.ownerOpenUrl)
  assert.equal(entry.origin, new URL(ready.url).origin)
  assert.equal(entry.protocol, 'http:')
  assert.equal(entry.hostname, '127.0.0.1')
  assert.equal(entry.pathname, gate)
  assert.equal(entry.search, demo ? '?owner' : '')
  assert.equal(Boolean(ready.demo), demo)
  assert.equal(ready.openUrl !== ready.ownerOpenUrl, demo)
  if (demo) assert.equal(new URLSearchParams(new URL(ready.openUrl).hash.slice(1)).get('as'), 'owner')
  const fields = new URLSearchParams(entry.hash.slice(1))
  assert.ok(fields.get('rer-dev') && !fields.has('as') && !fields.has('next'))
  return entry
}

// One navigation per empty context. Observe history changes before the exchange
// in the browser, since fragments are always absent from HTTP requests.
async function visit(browser, entry, width, replay, check) {
  const context = await browser.newContext({ viewport: { width, height: 960 } })
  try {
    assert.equal((await context.cookies()).length, 0)
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    const { origin } = entry
    let cleared = false, foreign = false
    const exchanges = [], documents = []
    const cdp = await context.newCDPSession(page)
    await cdp.send('Page.enable')
    await cdp.send('Network.enable')
    cdp.on('Page.navigatedWithinDocument', ({ url }) => {
      if (url === origin + gate + entry.search) cleared = true
    })
    cdp.on('Network.requestWillBeSent', ({ request }) => {
      if (request.url === origin + gate && request.method === 'POST') exchanges.push(cleared)
    })
    page.on('response', response => {
      const request = response.request()
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        documents.push([response.url(), response.status()])
      }
    })
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) return route.continue()
      foreign = true
      return route.abort()
    })
    const [exchange] = await Promise.all([
      page.waitForResponse(r => r.url() === origin + gate && r.request().method() === 'POST'),
      page.goto(entry.href, { waitUntil: 'commit' }),
    ])
    assert.equal(exchange.status(), replay ? 403 : 204)
    assert.equal(exchange.headers().location, replay ? undefined : '/app')
    await check(page, documents)
    assert.deepEqual(exchanges, [true])
    assert.equal(documents[0][0], origin + gate + entry.search)
    assert.equal(documents[0][1], 200)
    assert.equal(new URL(page.url()).hash, '')
    assert.equal(foreign, false)
    console.log('Exchange', exchange.status(), 'fragment cleared before POST')
  } finally { await context.close() }
}

async function owner(page, origin) {
  const response = await page.request.get(origin + '/auth/session', { maxRedirects: 0 })
  assert.equal(response.status(), 200)
  const { kind, operator } = await response.json()
  assert.deepEqual([kind, operator.role, operator.status], ['native', 'owner', 'active'])
  const cookies = await page.context().cookies(origin)
  assert.ok(cookies.some(c => c.httpOnly && c.name.startsWith('operator_session_local_')))
  return operator
}

async function signedOut(context, origin) {
  assert.equal((await context.cookies()).length, 0)
  assert.equal((await context.request.get(origin + '/auth/session', { maxRedirects: 0 })).status(), 401)
}

// The installer claims the owner. Confirm Gasket's separate first run in
// its own context, then discard that session before opening the work list.
export async function confirmOwner(browser, ready) {
  const entry = entryFor(ready, false)
  await visit(browser, entry, 1440, false, async page => {
    await page.waitForURL(entry.origin + '/setup')
    await owner(page, entry.origin)
    const result = await page.request.post(entry.origin + '/setup', {
      headers: { origin: entry.origin }, form: { confirm: 'yes' }, maxRedirects: 0,
    })
    assert.equal(result.status(), 303)
    assert.equal(result.headers().location, '/app')
    console.log('First run reached setup automatically and confirmed the owner')
  })
}

export async function openWork(browser, ready, mode, width, snapshot, inspect) {
  const demo = mode === 'demo'
  const entry = entryFor(ready, demo)
  const { origin } = entry
  const before = snapshot()
  const guest = await browser.newContext()
  try {
    const key = new URLSearchParams(entry.hash.slice(1)).get('rer-dev')
    const refused = await guest.request.post(origin + gate, {
      headers: { origin: 'http://127.0.0.2', 'sec-fetch-site': 'cross-site' },
      data: { key }, maxRedirects: 0,
    })
    assert.equal(refused.status(), 403)
    await signedOut(guest, origin)
    assert.deepEqual(snapshot(), before)
    console.log(mode, width, 'foreign origin 403, no cookies, session 401')
  } finally { await guest.close() }

  const capture = async (page, view) => {
    const pictures = mode === 'access-restored' ? process.env.GASKET_RECOVERY_SCREENSHOTS : process.env.GASKET_OPEN_SCREENSHOTS
    assert.ok(!(await page.locator('body').innerText()).includes(new URLSearchParams(entry.hash.slice(1)).get('rer-dev')))
    if (pictures) await page.screenshot({ path: join(pictures, `${mode}-${view}-${width}.png`) })
  }
  await visit(browser, entry, width, false, async (page, documents) => {
    await page.waitForURL(origin + '/app', { waitUntil: 'load' })
    const operator = await owner(page, origin)
    assert.equal((await page.title()).endsWith(' Demo'), demo)
    assert.equal(await page.locator('a[href^="/signin"]').count(), 0)
    assert.ok(await page.locator('main .gk-work').isVisible())
    assert.ok(await page.locator('.gk-work-card').isVisible())
    assert.equal(await page.locator('.gk-person').getAttribute('title'), operator.email)
    assert.equal(await page.locator('.gk-site-chip span').textContent(), before.site)
    await page.evaluate(() => document.fonts.ready.then(() => true))
    assert.deepEqual(await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth]), [width, width])
    assert.equal(page.url(), origin + '/app')
    assert.deepEqual(documents.slice(1), [[origin + '/app', 200]])
    await inspect?.(page, operator)
    await capture(page, 'work')
    console.log(mode, width, 'automatic /app 200, active native owner, work visible, no sign-in link')
  })
  const after = snapshot()
  assert.deepEqual(after, { ...before, audit: before.audit + 1, proof: before.proof + 1 })
  await visit(browser, entry, width, true, async (page, documents) => {
    await page.getByRole('alert').waitFor()
    assert.equal(page.url(), origin + gate + entry.search)
    assert.equal(documents.length, 1)
    await signedOut(page.context(), origin)
    await capture(page, 'replay')
  })
  assert.deepEqual(snapshot(), after)
  console.log(mode, width, 'replay 403, no cookies, session 401, one audit and step-up across all attempts')
}
