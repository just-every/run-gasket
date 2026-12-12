// Keep CLI events (including both launch credentials), errors and browser data
// in the disposable namespace. Only controlled summaries leave this process.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { ledger, site } from './ledger.mjs'
import { initialize, open } from './browser.mjs'

const { chromium } = createRequire(resolve('package.json'))('@playwright/test')
const candidate = process.argv[2] === 'candidate'
const cli = 'node_modules/@runeditrun/rer'
function rer(...args) {
  const child = spawn(process.execPath, [cli + '/global/rer.mjs', ...args, '--json'],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  const ready = Promise.withResolvers()
  let diagnostic = ''
  child.stderr.on('data', bytes => { diagnostic += bytes })
  createInterface({ input: child.stdout }).on('line', line => {
    let event
    try { event = JSON.parse(line) } catch { return }
    if (event.event === 'ready') ready.resolve(event)
    if (event.event === 'error') diagnostic += line
  })
  const done = new Promise(resolve => child.once('close', code => {
    if (code !== 0) {
      const markers = ['migration','build','setup','refused','install','pnpm','chromium','timeout',
        'owner entry','exchange','port','incompatible','lockfile','missing','TypeError','SyntaxError',
        'EACCES','ENOENT','ERR_MODULE_NOT_FOUND','ERR_SQLITE_ERROR','ENOTFOUND']
      console.log('Command exited', code, markers.filter(m => diagnostic.toLowerCase().includes(m.toLowerCase())))
    }
    resolve(code)
    ready.resolve(null)
  }))
  return { done, ready: ready.promise }
}

async function measure(mode, browser) {
  const demo = mode === 'demo'
  console.log(mode, demo ? 'RER_OWNER_OPEN (separate from persona)' : 'RER_OPEN')
  const server = rer(mode, '--foreground')
  let started = false, state, previous
  try {
    if (!demo) {
      const initial = await server.ready
      assert.ok(initial)
      started = true
      previous = initial.ownerOpenUrl
      await initialize(browser, initial, candidate)
      ledger('.wrangler/state', false)
    }
    for (const width of [1440, 390]) {
      console.log(mode, width, 'requesting fresh native entry')
      const launch = started ? rer(mode, '--foreground') : server
      const ready = await launch.ready
      assert.ok(ready)
      if (started) assert.equal(await launch.done, 0)
      started = true
      assert.ok(ready.ownerOpenUrl && ready.ownerOpenUrl !== previous)
      previous = ready.ownerOpenUrl
      state = demo ? ready.demo.state : '.wrangler/state'
      if (demo) assert.ok(state.startsWith(resolve('.rer/demo') + '/'))
      await open(browser, width, ready, demo, candidate, () => ledger(state, demo))
      console.log(mode, width, 'complete')
    }
  } finally {
    if (started) {
      assert.equal(await rer(mode, '--stop').done, 0)
      assert.equal(await server.done, 0)
      if (demo) assert.ok(!existsSync(state))
      console.log(mode, 'stopped')
    }
  }
}

function failure(error) {
  // Never echo a URL, server transcript, assertion operands or Playwright error.
  const lines = [...String(error.stack).matchAll(/native-open\/(run|ledger|browser)\.mjs:\d+:\d+/g)]
  console.log('Failure', error instanceof assert.AssertionError ? 'assertion' :
    error.name === 'TimeoutError' ? 'timeout' : 'exception', lines.map(m => m[0]))
  process.exitCode = 1
}
async function run() {
  const version = JSON.parse(readFileSync(cli + '/package.json')).version
  assert.equal(version, candidate ? '0.2.243-dev.g3da085ad' : '0.2.243')
  console.log('Installed rer', version, 'starting synthetic setup')
  writeFileSync('../answers.json', JSON.stringify({ MAIL_PROVIDER: 'none',
    company: { name: site, timeZone: 'America/Chicago' } }), { mode: 0o600 })
  assert.equal(await rer('setup', '--owner-email', 'owner@ridgeway.test',
    '--answers', '../answers.json', '--non-interactive').done, 0)
  const browser = await chromium.launch()
  console.log('Chromium', browser.version())
  try {
    await measure('preview', browser).catch(failure)
    const original = ledger('.wrangler/state', false)
    await measure('demo', browser).catch(failure)
    assert.deepEqual(ledger('.wrangler/state', false), original)
    console.log('Original site and native proof counts unchanged by demo')
  } finally { await browser.close() }
}
await run().catch(failure)
