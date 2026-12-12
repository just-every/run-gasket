// Only the actual owner URL is opened, once in each empty browser context.
// Observe Chromium's history and network without modifying the gate's script.
import assert from 'node:assert/strict'

const gate = '/__dev/key'
async function visit(browser, width, entry, replay, candidate, site, demo) {
  const context = await browser.newContext({ viewport: { width, height: 960 } })
  try {
    const { origin } = entry
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    assert.equal((await context.cookies()).length, 0)
    const cdp = await context.newCDPSession(page)
    await cdp.send('Page.enable')
    await cdp.send('Network.enable')
    let stripped = false, cleanAtPost = false, posts = 0, foreign = false
    cdp.on('Page.navigatedWithinDocument', e => {
      if (e.url === origin + gate + entry.search) stripped = true
    })
    cdp.on('Network.requestWillBeSent', ({ request }) => {
      if (request.url === origin + gate && request.method === 'POST') {
        posts++
        cleanAtPost = stripped
      }
    })
    const documents = []
    page.on('response', res => {
      const req = res.request()
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) documents.push(res)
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
    console.log('Exchange', exchange.status(), 'fragment removed before POST', cleanAtPost)
    assert.equal(exchange.status(), replay ? 403 : 204)
    assert.ok(cleanAtPost)
    assert.equal(exchange.headers().location, !replay && candidate ? '/app' : undefined)
    const session = () => context.request.get(origin + '/auth/session', { maxRedirects: 0 })
    if (replay) {
      await page.getByRole('alert').waitFor()
      assert.equal(page.url(), origin + gate + entry.search)
      assert.equal((await context.cookies()).length, 0)
      assert.equal((await session()).status(), 401)
      console.log('Replay refused, no cookies, session 401')
    } else {
      const path = candidate ? '/app' : '/'
      await page.waitForURL(origin + path, { waitUntil: 'load' })
      const response = await session()
      assert.equal(response.status(), 200)
      const value = await response.json()
      assert.equal(value.kind, 'native')
      assert.equal(value.operator.role, 'owner')
      assert.equal(value.operator.status, 'active')
      const cookies = await context.cookies(origin)
      assert.ok(cookies.some(c => c.httpOnly && c.name.startsWith('operator_session_local_')))
      assert.equal((await page.title()).endsWith(' Demo'), demo)
      const signin = page.locator('a[href^="/signin"]')
      const work = page.locator('main .gk-work')
      if (candidate) {
        assert.ok(await work.isVisible())
        assert.equal(await signin.count(), 0)
        assert.equal(await page.locator('.gk-person').getAttribute('title'), value.operator.email)
        assert.equal(await page.locator('.gk-site-chip span').textContent(), site)
        assert.ok(await page.locator('.gk-work-card').isVisible())
      } else {
        assert.ok(await signin.isVisible())
        assert.equal(await work.count(), 0)
        assert.equal(documents[1].headers()['x-rer-document'], 'lobby')
      }
      await page.evaluate(() => document.fonts.ready.then(() => true))
      const layout = await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth])
      console.log('Session 200 active native owner, automatic', path, 'work visible', await work.isVisible(),
        'sign-in visible', await signin.isVisible(), 'layout', layout)
      assert.deepEqual(layout, [width, width])
      assert.equal(page.url(), origin + path)
      assert.equal(documents[1].url(), origin + path)
      assert.equal(documents[1].status(), 200)
    }
    assert.equal(documents.length, replay ? 1 : 2)
    assert.equal(documents[0].url(), origin + gate + entry.search)
    assert.equal(documents[0].status(), 200)
    assert.equal(new URL(page.url()).hash, '')
    assert.equal(posts, 1)
    assert.equal(foreign, false)
  } finally { await context.close() }
}

export async function open(browser, width, ready, demo, candidate, ledger) {
  assert.equal(Boolean(ready.demo), demo)
  const entry = new URL(ready.ownerOpenUrl)
  assert.equal(entry.origin, new URL(ready.url).origin)
  assert.equal(entry.protocol, 'http:')
  assert.equal(entry.hostname, '127.0.0.1')
  assert.equal(entry.pathname, gate)
  assert.equal(entry.search, demo && candidate ? '?owner' : '')
  assert.equal(ready.openUrl !== ready.ownerOpenUrl, demo)
  if (demo) assert.equal(new URLSearchParams(new URL(ready.openUrl).hash.slice(1)).get('as'), 'owner')
  const fields = new URLSearchParams(entry.hash.slice(1))
  assert.equal(fields.get('next'), candidate ? null : '/')
  const key = fields.get('rer-dev')
  assert.ok(key && !fields.has('as'))
  const before = ledger()
  const guest = await browser.newContext()
  try {
    const denied = await guest.request.post(entry.origin + gate, {
      headers: { origin: 'http://127.0.0.2', 'sec-fetch-site': 'cross-site' },
      data: { key }, maxRedirects: 0,
    })
    assert.equal(denied.status(), 403)
    assert.equal((await guest.cookies()).length, 0)
    assert.equal((await guest.request.get(entry.origin + '/auth/session')).status(), 401)
    assert.deepEqual(ledger(), before)
    console.log('Foreign origin refused 403, no cookies, session 401')
  } finally { await guest.close() }
  await visit(browser, width, entry, false, candidate, before.site, demo)
  const after = ledger()
  assert.deepEqual(after, { ...before, audit: before.audit + 1, proof: before.proof + 1 })
  await visit(browser, width, entry, true, candidate, before.site, demo)
  assert.deepEqual(ledger(), after)
  console.log('One native audit and step-up, unchanged on replay')
}

// The setup command claims the installation. Gasket's distinct first-run
// confirmation needs a signed-in owner. Use a separate automatic Open and
// submit the real form endpoint without following its redirect. Drop the
// entire browser context before measuring either initialized viewport.
export async function initialize(browser, ready, candidate) {
  const entry = new URL(ready.ownerOpenUrl)
  assert.equal(entry.hostname, '127.0.0.1')
  assert.equal(entry.pathname, gate)
  assert.equal(ready.openUrl, ready.ownerOpenUrl)
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
  try {
    const page = await context.newPage()
    const [exchange] = await Promise.all([
      page.waitForResponse(r => r.url() === entry.origin + gate && r.request().method() === 'POST'),
      page.goto(entry.href, { waitUntil: 'commit' }),
    ])
    assert.equal(exchange.status(), 204)
    await page.waitForURL(entry.origin + (candidate ? '/setup' : '/'))
    const session = await context.request.get(entry.origin + '/auth/session')
    assert.equal(session.status(), 200)
    const value = await session.json()
    assert.equal(value.kind, 'native')
    assert.equal(value.operator.role, 'owner')
    const confirmed = await context.request.post(entry.origin + '/setup', {
      headers: { origin: entry.origin }, form: { confirm: 'yes' }, maxRedirects: 0,
    })
    assert.equal(confirmed.status(), 303)
    assert.equal(confirmed.headers().location, '/app')
    console.log('First-run automatic', candidate ? '/setup' : '/', 'native owner confirmed 303, redirect not followed')
  } finally { await context.close() }
}
