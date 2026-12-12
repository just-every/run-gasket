import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { confirmOwner, openWork } from './browser.mjs'
import { localRer } from './launcher.mjs'
import { snapshot } from './site.mjs'

// Check native Open on the same restored installation used for mail-off
// acceptance. Each empty browser context obtains its own owner session.
export async function restoredOwnerOpen(target, { email, operator, site, workId, staff }) {
  const rer = localRer(target.root)
  assert.equal(await rer('setup', '--owner-email', email, '--non-interactive').done, 0)
  const browser = await chromium.launch()
  const server = rer('preview', '--foreground')
  try {
    let ready = await server.ready
    assert.ok(ready?.ownerOpenUrl, 'restored preview issued a native owner Open')
    await confirmOwner(browser, ready)
    const state = join(target.root, '.wrangler/state')
    const inspect = async (page, owner) => {
      assert.equal(owner.id, operator)
      await page.locator(`main .gk-work-card .gk-task a[href="/app/work/${workId}"]`).waitFor()
      const get = async path => {
        const response = await page.request.get(new URL(path, page.url()).href, { maxRedirects: 0 })
        assert.equal(response.status(), 200)
        return response.json()
      }
      const roster = await get('/auth/operators')
      const held = roster.find(row => row.id === staff.operatorId)
      assert.deepEqual([held?.status, held?.role, held?.needsInvite], ['inactive', 'member', true])
      const primary = await get('/api/gasket/sites/primary')
      assert.deepEqual(primary.members.find(row => row.member_id === staff.id), staff.scope)
    }
    for (const width of [1440, 390]) {
      const fresh = rer('preview', '--foreground')
      const next = await fresh.ready
      assert.equal(await fresh.done, 0)
      assert.ok(next?.ownerOpenUrl && next.ownerOpenUrl !== ready.ownerOpenUrl)
      ready = next
      await openWork(browser, ready, 'access-restored', width, () => snapshot(state, false, site), inspect)
    }
    console.log('Restored site, work and held maintainer verified through native owner Open at both widths')
  } catch (error) {
    // Playwright errors can include a navigation's credential-bearing URL.
    const frames = String(error.stack).match(/owner-open\/(?:restored|browser|site)\.mjs:\d+:\d+/g)
    throw new Error(`Restored owner Open failed (${error.name}) at ${frames?.join(', ') ?? 'browser startup'}`)
  } finally {
    try {
      assert.equal(await rer('preview', '--stop').done, 0)
      assert.equal(await server.done, 0)
    } finally { await browser.close() }
  }
}
