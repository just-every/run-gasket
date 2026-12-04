import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { harness } from './harness.mjs'
import { installation } from './installation.mjs'

export async function companySetupJourney() {
  const install = await installation()
  const answerFile = join(install.root, 'company-answers.json')
  const ownerEmail = 'owner@example.test'
  const company = {
    name: 'Alder Works',
    timeZone: 'America/Chicago',
    email: 'repairs@example.test',
    phone: '+1 (312) 555-0104 ext. 73',
    website: 'https://example.test/contact',
  }
  async function setup(details) {
    await writeFile(answerFile, JSON.stringify({ OWNER_EMAIL: ownerEmail, company: details }), { mode: 0o600 })
    await install.rer('setup', '--answers', answerFile)
    return harness({ installation: install, buildRoot: install.root })
  }
  async function siteAndHistory(h, owner) {
    return {
      site: await h.api('site', owner),
      audit: (await h.api('audit?action=site.initialize', owner)).rows,
      assets: await h.api('assets', owner),
    }
  }

  try {
    let expected
    const first = await setup(company)
    try {
      assert.equal((await first.raw('/setup/state')).status, 200)
      const home = await first.raw('/')
      assert.equal(home.status, 200)
      assert.equal(home.headers.get('cache-control'), 'no-store')
      const html = await home.text()
      assert.ok(html.includes(company.name) && html.includes('Report equipment trouble'))
      assert.ok(html.includes('href="mailto:repairs@example.test"'))
      assert.ok(html.includes('href="tel:+13125550104;ext=73"'))
      assert.ok(html.includes('href="/signin?returnTo=%2Fapp"'))
      assert.equal((await first.raw('/app')).headers.get('location'), '/signin?returnTo=%2Fapp')
      assert.equal((await first.raw('/api/gasket/assets')).status, 401)
      const head = await first.raw('/', { method: 'HEAD' })
      assert.equal(head.status, 200)
      assert.equal(await head.text(), '')

      const owner = await first.signIn(ownerEmail)
      assert.equal((await first.raw('/app', { cookie: owner })).headers.get('location'), '/setup')
      const confirmed = await first.raw('/setup', { cookie: owner, form: new URLSearchParams({
        confirm: 'yes', displayName: 'Alder owner',
      }) })
      assert.equal(confirmed.headers.get('location'), '/app')
      assert.equal((await first.raw('/app', { cookie: owner })).status, 200)
      const initial = await siteAndHistory(first, owner)
      assert.equal(initial.site.name, company.name)
      assert.equal(initial.site.timezone, company.timeZone)
      assert.equal(initial.audit.length, 1)
      assert.equal(initial.audit[0].actor_name, 'Installer')
      assert.deepEqual(initial.assets, [])
      await first.api('site.configure', owner, { name: 'Alder Plant', timezone: 'America/Denver', leadDays: 12 })
      await first.api('asset.create', owner, { tag: 'AW-1', name: 'Cooling pump', location: 'Plant room' })
      expected = await siteAndHistory(first, owner)

      const { id } = await first.api('access.give', owner, { name: 'Alder maintainer', email: 'staff@example.test', role: 'maintainer' })
      const staff = await first.signIn('staff@example.test')
      assert.equal((await first.api('me', staff)).id, id)
      assert.equal((await first.raw('/app', { cookie: staff })).status, 200)
      assert.equal((await first.raw('/app/access', { cookie: staff })).status, 403)
    } finally { await first.close() }

    const privateSettings = await readFile(join(install.root, '.dev.vars'))
    for (const details of [company, { name: company.name, timeZone: 'America/New_York' }]) {
      const reopened = await setup(details)
      try {
        const owner = await reopened.signIn(ownerEmail)
        assert.deepEqual(await siteAndHistory(reopened, owner), expected)
        assert.ok(privateSettings.equals(await readFile(join(install.root, '.dev.vars'))), 'setup leaves private settings byte-for-byte intact')
        if (!details.email) {
          const home = await reopened.raw('/')
          assert.equal(home.status, 200)
          const html = await home.text()
          assert.ok(html.includes('href="/signin?returnTo=%2Fapp"'))
          assert.ok(!html.includes('mailto:') && !html.includes('tel:'))
          assert.ok(html.includes('Maintenance workspace') && !html.includes('Report equipment trouble'))
        }
      } finally { await reopened.close() }
    }
  } finally { await install.remove() }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await companySetupJourney()
  console.log('Company setup passed: reporting page, native sign-in and replay-safe site initialization')
}
