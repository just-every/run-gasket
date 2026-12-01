import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { harness } from '../../tests/gasket/harness.mjs'

const read = async name => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'))
const profile = await read('branding.json')
const office = await read('office.json')
const h = await harness()
try {
  const owner = await h.owner()
  const app = path => h.raw(path, { cookie: owner })
  const api = (path, input, status) => h.api(path, owner, input, status)
  assert.ok((await (await h.raw('/')).text()).includes(profile.name))
  assert.ok((await (await h.raw('/signin')).text()).includes(profile.name))
  assert.equal((await app('/app')).headers.get('location'), '/app/site')
  assert.ok((await (await app('/app/site')).text()).includes(`value="${office.site.timezone}"`))
  const site = await h.submit('site.configure', owner, office.site, '/app/assets')
  assert.equal(site.searchParams.get('error'), null)
  assert.equal((await api('site')).timezone, office.site.timezone)
  const workPage = await (await app('/app')).text()
  assert.ok(workPage.includes(`<h1>${profile.copy.workTitle}</h1>`))
  assert.ok(workPage.includes('href="/installation-theme.css"'))
  const css = await h.raw('/installation-theme.css')
  assert.equal(css.status, 200)
  assert.match(css.headers.get('content-type'), /^text\/css/)
  assert.ok((await css.text()).toLowerCase().includes(`--rer-accent: ${profile.primaryColor.toLowerCase()}`))

  const { id: field } = await api('customfield.save', office.field)
  const register = await (await app('/app/assets')).text()
  assert.ok(register.includes(profile.copy.assetsDescription))
  assert.match(register, new RegExp(`<select(?=[^>]* name="cf\\.${field}")(?=[^>]* required)[^>]*>`),
    'the asset creation form exposes the required field')
  await api('asset.create', office.hearingAsset, 400)
  const created = await h.submit('asset.create', owner, {
    ...office.hearingAsset, [`cf.${field}`]: office.hearingService,
  }, '/app/assets/{id}')
  assert.equal(created.searchParams.get('error'), null)
  const hearing = created.pathname.split('/').pop()
  const { id: other } = await api('asset.create', {
    ...office.otherAsset, customValues: { [field]: office.otherService },
  })
  const list = await (await app('/app/assets')).text()
  assert.ok(list.includes(`${office.field.name}: ${office.hearingService}`))
  assert.ok(list.includes(`${office.field.name}: ${office.otherService}`))
  const params = new URLSearchParams({ field, value: office.hearingService })
  assert.deepEqual((await api(`assets?${params}`)).map(row => row.id), [hearing])
  assert.deepEqual((await api(`search?kind=asset&${params}`)).rows.map(row => row.id), [hearing])
  const csv = await (await app(`/app/assets.csv?${params}`)).text()
  for (const value of [office.field.name, office.hearingService, office.hearingAsset.tag]) assert.ok(csv.includes(value))
  assert.ok(!csv.includes(office.otherAsset.tag))

  const { today } = await api('me')
  const work = (asset, title, priority = 'normal') => api('workorder.create', { asset, title, priority, due: today })
  const rule = await api('rules.save', {
    ...office.rule,
    conditions: [...office.rule.conditions, { field: `custom:${field}`, op: 'eq', value: office.hearingService }],
  })
  assert.equal(rule.paused, true)
  const before = await work(hearing, 'Check hearing-room audio')
  const preview = await api('rules.preview', { rule: rule.id, revision: rule.revision })
  assert.ok(preview.rows.some(row => row.entityId === before.id && row.matched))
  assert.equal((await api(`work/${before.id}`)).priority, 'normal')
  await api('rules.control', { rule: rule.id, revision: rule.revision, paused: false, reason: 'Preview reviewed' })
  for (const [asset, title, priority, expected] of [
    [hearing, 'Restore video before the hearing', 'normal', 'high'],
    [other, 'Clear the scanner feed', 'normal', 'normal'],
    [hearing, 'Restore a failed call during a hearing', 'emergency', 'emergency'],
  ]) {
    const { id } = await work(asset, title, priority)
    assert.equal((await api(`work/${id}`)).priority, expected)
  }
  assert.equal((await api(`work/${before.id}`)).priority, 'normal')
  console.log('Juniper Legal branding, asset list, search, CSV, and hearing-equipment rule passed')
} finally {
  await h.close()
}
