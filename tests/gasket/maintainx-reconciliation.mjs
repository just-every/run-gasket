import assert from 'node:assert/strict'
import { file, harness } from './harness.mjs'

const csv = (name, content) => file(name + '.csv', content, 'text/csv')
const header = 'ID,Name,Location'
const assets = csv('assets', header + '\n1,Press,Shop\n2,Pump,Shop')
const readingHeader = 'Meter ID,Meter Name,Asset Name,Unit of Measure (U/M),Reading,Entered On'
const readings = rows => csv('readings', [readingHeader, ...rows].join('\n'))
const inputPart = 'ID,Name,Quantity,Unit Cost,Total Cost,Currency'
const acceptedReading = '5,Hours,Press,h,10,2026-01-03'

export async function maintainxReconciliation() {
  const h = await harness()
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, {name: 'Test plant', timezone: 'UTC'})
    await h.api('access.give', owner, {name: 'Lee West', email: 'lead@example.test', role: 'lead'})
    const lead = await h.signIn('lead@example.test')
    const preview = data => h.api('import.preview', owner, data)
    const apply = async data => {
      const { fingerprint } = await preview(data)
      const job = await h.api('import.apply', owner, { ...data, fingerprint })
      assert.equal(job.state, 'completed')
      return job
    }
    const parts = csv('parts', [inputPart, '3,Uncounted,,1.00,,USD', '4,Empty,0,,12.00,USD',
      '5,Local,2,5.00,10.00,CAD', '6,Malformed,3,$,,USD', '7,Valid,0.125,2.44,0.31,USD'].join('\n'))
    const current = await preview({assets, assetStatus: csv('status',
      'ID,Asset ID,Status,Started At,Ended At,Created on,Downtime Type\n9,1,Offline,2026-01-01,Current,2026-01-01,Unplanned')})
    assert.deepEqual(current.rejected.map(row => row.sourceId), ['assetStatus:9'])
    assert.match(current.rejected[0].reason, /ongoing outage/)
    const unmarked = csv('prices', inputPart + '\n8,Unspecified,2,5.00,$10.00,')
    const priceWithoutCurrency = await preview({assets, parts: unmarked})
    assert.deepEqual(priceWithoutCurrency.rejected.map(row => row.sourceId), ['part:8'])
    const usd = await preview({assets, parts: unmarked, sourceCurrency: 'USD'})
    assert.equal(usd.entities.part.create, 1)
    const contradictory = await preview({assets, parts, sourceCurrency: 'USD'})
    assert.ok(contradictory.rejected.some(row => row.sourceId === 'part:5'))
    const priced = await preview({assets, parts})
    const unknown = await h.raw('/api/gasket/import.preview', {cookie: owner, body: {assets, vendors: csv('vendors','ID,Name\n1,Fasteners')}})
    const multi = new FormData()
    for (const value of [header + '\n1,Press,Shop', header + '\n2,Pump,Shop'])
      multi.append('assets', new Blob([value]), 'assets.csv')
    const repeated = await h.raw('/api/gasket/import.preview', {cookie: owner, form: multi})
    const ambiguous = await h.raw('/api/gasket/import.preview', {cookie: owner, body: {assets: csv('assets', header + ',Name\n1,Press,Shop,Pump')}})
    const overflow = await h.raw('/api/gasket/import.preview', {cookie: owner, body: {assets: csv('assets', header + '\n1,Press,Shop,Extra')}})

    const users = file('users.json', JSON.stringify({users: [
      {id: 5, firstName: 'Lee', lastName: 'West', email: 'another@example.test', authType: 'NORMAL',
        role: 'REQUESTER', createdAt: '2025-01-01T00:00:00Z', lastVisitedAt: '2025-01-02T00:00:00Z'},
      {id: 6, firstName: 'Original', lastName: 'Owner', email: h.vars.OWNER_EMAIL, authType: 'NORMAL',
        role: 'ADMIN', createdAt: '2025-01-01T00:00:00Z', lastVisitedAt: '2025-01-02T00:00:00Z'},
    ], nextCursor: null, nextPageUrl: null}), 'application/json')
    const work = csv('work', ['ID,Title,Status,Completed on,Created on,Due Date,Assigned to,Asset ID,Work Type,Priority,Description',
      '5,Inspect,Open,,2026-01-01T07:30:42,2026-01-02,Lee West,1,Reactive',
      '6,Repair,Open,,2026-01-01T07:30:42,2026-01-02,Original Owner,1,Reactive',
      '7,Check,In Progress,,2026-01-01T07:30:42,2026-01-02,,2,Reactive,High,"Vérifier le bruit, puis noter « OK ».\nIsolate drive before service."'].join('\n'))
    const profile = {id: 20, firstName: 'Robin', lastName: 'Smith', email: 'robin@example.test',
      role: 'MEMBER', authType: 'NORMAL', createdAt: '2025-01-01T00:00:00Z', lastVisitedAt: '2025-01-02T00:00:00Z'}
    const roleExport = file('roles.json', JSON.stringify({users: [profile,
      {...profile, id: 21, email: 'removed@example.test', removedFromOrganization: true, customRole: null},
      {...profile, id: 22, email: 'restricted@example.test', removedFromOrganization: false, customRole: 'Read equipment'},
      {...profile, id: 23, email: 'standard@example.test', removedFromOrganization: false, customRole: null},
    ], nextCursor: null, nextPageUrl: null}), 'application/json')
    const roles = await preview({assets, users: roleExport})
    assert.deepEqual(roles.rejected.map(row => row.sourceId), ['member:20', 'member:21', 'member:22'])
    assert.equal(roles.entities.member.create, 1)
    const roster = await apply({assets, users, work, readings: readings([acceptedReading])})
    const rosterVisible = who => h.api('metrics', who).then(metrics => metrics.quality.unresolvedImports.some(job => job.id === roster.job))
    const orders = await h.api('work', owner)
    const sourceOwner = (await h.api('members', owner)).find(member => member.role === 'owner')
    const assigned = orders.find(order => order.title === 'Repair')
    const checked = await h.api('work/' + orders.find(order => order.title === 'Check').id, owner)
    assert.deepEqual([checked.status, checked.priority, checked.description], ['in_progress', 'high',
      'Vérifier le bruit, puis noter « OK ».\nIsolate drive before service.'])
    const next = {assets: csv('assets', header + '\n2,Pump,Shop\n1,Press,Shop'),
      readings: readings(['5,Hours,Press,h,9,2026-01-04', '5,Hours,Press,h,11,2026-01-05'])}
    const overlap = await preview(next)
    const oldMeterUnits = await preview({assets, readings: readings([acceptedReading, '5,Hours,Pump,km,11,2026-01-06'])})
    assert.deepEqual(priced.rejected.map(row => row.sourceId), ['part:3', 'part:4', 'part:5', 'part:6'])
    assert.deepEqual([unknown.status, repeated.status, ambiguous.status, overflow.status], [400, 400, 400, 400])
    assert.equal(await rosterVisible(owner), true)
    assert.equal(await rosterVisible(lead), false)
    assert.deepEqual(orders.map(order => order.title).sort(), ['Check', 'Repair'])
    assert.equal(assigned?.assignee_id, sourceOwner.id)
    assert.equal(checked.created_at, Date.parse('2026-01-01T07:30:42Z'))
    assert.deepEqual(overlap.conflicts, [])
    assert.equal(overlap.entities.reading.notCarried, 1)
    assert.equal(oldMeterUnits.entities.reading.notCarried, 1)
    await h.api('import.preview', lead, {assets,users}, 403)
    await h.api('import.job', lead, {job: roster.job,action:'resume'}, 403)
    await h.api('import.job', lead, {job: roster.job,action:'undo'}, 403)
    assert.deepEqual(await h.api('imports', lead), [])
    const reordered = await preview({assets, readings: csv('another-range',
      'Reading,Entered On,Meter ID,Meter Name,Unit of Measure (U/M),Asset Name\n10,2026-01-03,5,Hours,h,Press')})
    assert.deepEqual(reordered.entities.reading, {input: 1, create: 0, unchanged: 1, notCarried: 0})
    assert.deepEqual(reordered.conflicts, [])
    const continuation = await apply(next)
    assert.equal(continuation.entities.reading.create, 1)
    const press = (await h.api('assets', owner)).find(asset => asset.name === 'Press')
    const events = (await h.api('assets/' + press.id + '/history', owner)).events
    assert.equal(events.filter(event => event.kind === 'reading').length, 2)
    const initialJob = (await h.api('imports', owner)).find(job => job.id === roster.job)
    assert.ok(initialJob.blockers.some(blocker => blocker.kind === 'meter'),
      'the original meter cannot be undone while a later import owns one of its readings')
    await h.api('import.job', owner, {job: roster.job, action:'undo'}, 409)
    assert.equal((await h.api('import.job', owner, {job: continuation.job, action: 'undo'})).state, 'undone')
    assert.equal((await h.api('import.job', owner, {job: roster.job, action: 'undo'})).state, 'undone')
    assert.equal((await h.api('assets', owner)).length, 0)
    const stock = await apply({assets,parts})
    assert.equal(stock.entities.part.create, 1)
    const inventory = await h.api('parts', owner)
    assert.deepEqual(inventory.map(part => [part.name,part.onHand,part.stock_value]), [['Valid','0.125',31]])
  } finally { await h.close() }
}

if (import.meta.main) await maintainxReconciliation()
