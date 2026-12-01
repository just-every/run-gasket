import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { harness } from './harness.mjs'

export async function offlineWorkJourney() {
  const h = await harness({ clockOffset: 0 })
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Offline maintenance', timezone: 'UTC' })
    const email = 'offline-maintainer@example.test'
    await h.api('access.give', owner, { name: 'Field maintainer', email, role: 'maintainer' })
    const signedIn = await h.signIn(email)
    const second = await h.signIn(email)
    const enrollment = await h.raw('/api/gasket/offline/enroll', { cookie: signedIn, body: { name: 'Field tablet' } })
    assert.equal(enrollment.status, 200)
    const { id } = await enrollment.json()
    const page = await h.raw('/app/settings/devices', { cookie: owner })
    assert.equal(page.status, 200)
    assert.match(await page.text(), /Field tablet/)
    const bareSession = await h.raw('/api/gasket/offline/enroll', { cookie: signedIn, body: { name: 'Unknown browser' } })
    assert.equal(bareSession.status, 403, 'a repeated enrollment requires the browser proof')
    const revoked = await h.submit('offline.device.revoke', owner, { device: id }, '/app/settings/devices')
    assert.equal(revoked.searchParams.has('error'), false)
    assert.equal((await h.raw('/app/settings/devices', { cookie: signedIn })).status, 303)
    assert.equal((await h.raw('/app/settings/devices', { cookie: second })).status, 200)
  } finally {
    await h.close()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await offlineWorkJourney()
