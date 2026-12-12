import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, realpathSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium } from '@playwright/test'
import { snapshot, site } from './site.mjs'
import { confirmOwner, openWork } from './browser.mjs'

// Only run in the temporary checkout prepared by the CI script. The CLI
// event stream contains credentials. Never forward it or browser errors.
const launcher = realpathSync('node_modules/@runeditrun/rer/global/rer.mjs')
function rer(...args) {
  const child = spawn(process.execPath, [launcher, ...args, '--json'], { stdio: ['ignore', 'pipe', 'ignore'] })
  const ready = Promise.withResolvers()
  createInterface({ input: child.stdout }).on('line', line => {
    let event
    try { event = JSON.parse(line) } catch { return }
    if (event.event === 'ready') ready.resolve(event)
  })
  const done = new Promise(resolve => child.once('close', code => {
    ready.resolve(null)
    resolve(code)
  }))
  return { ready: ready.promise, done }
}

async function exercise(browser, mode) {
  const demo = mode === 'demo'
  const server = rer(mode, '--foreground')
  let ready = await server.ready
  assert.ok(ready, `${mode} failed to start`)
  try {
    if (!demo) await confirmOwner(browser, ready)
    for (const width of [1440, 390]) {
      // Reusing the running server issues a new, single-use credential.
      if (!demo || width !== 1440) {
        const fresh = rer(mode, '--foreground')
        const next = await fresh.ready
        assert.equal(await fresh.done, 0)
        assert.ok(next?.ownerOpenUrl && next.ownerOpenUrl !== ready.ownerOpenUrl)
        ready = next
      }
      const state = demo ? ready.demo.state : '.wrangler/state'
      if (demo) assert.ok(state.startsWith(resolve('.rer/demo') + '/'))
      await openWork(browser, ready, mode, width, () => snapshot(state, demo))
    }
  } finally {
    assert.equal(await rer(mode, '--stop').done, 0)
    assert.equal(await server.done, 0)
    if (demo) assert.ok(!existsSync(ready.demo.state))
    console.log(mode, 'stopped')
  }
}

async function run() {
  assert.equal(process.cwd(), process.env.GASKET_OPEN_CHECKOUT)
  assert.ok(!existsSync('.wrangler/state'))
  const answers = resolve('../answers.json')
  writeFileSync(answers, JSON.stringify({ MAIL_PROVIDER: 'none',
    company: { name: site, timeZone: 'America/Chicago' } }), { mode: 0o600, flag: 'wx' })
  assert.equal(await rer('setup', '--owner-email', 'owner@ridgeway.test',
    '--answers', answers, '--non-interactive').done, 0)
  const browser = await chromium.launch()
  console.log('Chromium', browser.version())
  try {
    await exercise(browser, 'preview')
    const original = snapshot('.wrangler/state', false)
    await exercise(browser, 'demo')
    assert.deepEqual(snapshot('.wrangler/state', false), original)
    console.log('Preview site and native sign-in history unchanged after demo')
  } finally { await browser.close() }
}

await run().catch(error => {
  const frames = String(error.stack).match(/owner-open\/(?:run|site|browser)\.mjs:\d+:\d+/g)
  console.error('Owner Open failed', error.name, frames)
  process.exitCode = 1
})
