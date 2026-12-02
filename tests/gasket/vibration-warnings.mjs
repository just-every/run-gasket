import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { localNow } from '../../src/gasket/dates.ts'
import { now, zone } from './clock.mjs'
import { file, harness } from './harness.mjs'
import { installation } from './installation.mjs'

export async function vibrationWarningJourney() {
  const instant = now()
  const h = await harness({ clockInstant: instant, pmGate: true }) // The PM test gate supplies the adjustable Worker clock.
  try {
    const at = minutes => localNow(zone, instant + minutes * 60_000)
    const today = at(0).slice(0, 10)
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Harbour Vibration Test', timezone: zone })
    const member = async (name, role) => {
      const email = `${role}@example.test`
      const { id } = await h.api('access.give', owner, { name, email, role })
      return { id, cookie: await h.signIn(email) }
    }
    const lead = await member('Lea Chen', 'lead')
    const tech = await member('Max Ortiz', 'maintainer')
    const source = 'Bearing sensor A'
    const main = await assetAndGauge('VIB-01', 'Cooling pump')
    const gaps = await assetAndGauge('VIB-02', 'Spare pump')
    const config = gauge => ({ meter: gauge, source, warning: '8', alarm: '10', maxGapMinutes: '15' })
    async function assetAndGauge(tag, name) {
      const { id: asset } = await h.api('asset.create', lead.cookie, { tag, name, location: 'Plant room' })
      const { id: meter } = await h.api('meter.create', lead.cookie, { asset, name: 'Drive-end vibration', unit: 'mm/s', kind: 'gauge' })
      return { asset, meter }
    }
    const report = async ({ asset }) => (await h.api(`reliability?asset=${asset}`, lead.cookie)).vibrationWarnings[0]
    const submitFeed = (gauge, value, minutes, options = {}) =>
      h.api('meter.feed', lead.cookie, { meter: gauge.meter, source, value, takenOn: at(minutes), unit: 'mm/s', ...options })
    await h.api('meter.vibration', tech.cookie, config(main.meter), 403)
    await h.api('meter.vibration', lead.cookie, { ...config(main.meter), warning: '10' }, 400)
    const manufacturer = 'Pump manufacturer technical library'
    const manualText = 'Vibration limits: warning 8 mm/s, alarm 10 mm/s.'
    const addManual = asset => h.api('document.add', lead.cookie, { asset, kind: 'manual', title: 'Pump service manual', source: manufacturer, file: file('manual.txt', manualText, 'text/plain') })
    const manual = await addManual(main.asset), unrelatedManual = await addManual(gaps.asset)
    const manualSection = 'Vibration limits, page 13'
    const watched = { ...config(main.meter), manualRevision: manual.revisionId, manualSection }
    await h.api('meter.vibration', lead.cookie, { ...watched, manualSection: '' }, 400)
    assert.equal((await h.api('meter.vibration', lead.cookie, { ...watched, manualRevision: unrelatedManual.revisionId }, 400)).error, 'invalid_vibration_manual')
    const route = `/app/assets/${main.asset}`
    const assetPage = await (await h.raw(route, { cookie: lead.cookie })).text()
    assert.match(assetPage, /Save vibration watch/)
    assert.match(assetPage, new RegExp(`value="${manual.revisionId}"`))
    assert.doesNotMatch(assetPage, new RegExp(unrelatedManual.revisionId))
    assert.equal((await h.submit('meter.vibration', lead.cookie, watched, route)).searchParams.get('error'), null)
    await h.api('meter.vibration', lead.cookie, config(gaps.meter))
    assert.equal((await report(main)).status, 'insufficient_coverage')

    await h.api('code.set', lead.cookie, { kind: 'failure_mode', key: 'bearing', label: 'Bearing failure' })
    async function repair(gauge, title, started) {
      const { id: workOrder } = await h.api('workorder.create', lead.cookie, { asset: gauge.asset, title, due: today, assignee: tech.id })
      const { downtime } = await h.api('downtime.start', tech.cookie, { workOrder, startedOn: at(started), reason: title, failureMode: 'bearing' })
      await h.api('downtime.end', tech.cookie, { workOrder, endedOn: at(started + 30) })
      const read = () => h.api(`work/${workOrder}`, tech.cookie)
      await h.api('workorder.submit', tech.cookie, { workOrder, version: (await read()).version })
      await h.api('workorder.review', owner, { workOrder, version: (await read()).version, decision: 'approve' })
      return { workOrder, downtime }
    }
    const earlier = await repair(main, 'Replaced the drive-end bearing', -2880)
    const later = await repair(main, 'Repaired the drive-end bearing mount', -1440)
    const other = await repair(gaps, 'Bearing repair on the spare pump', -900)

    const first = await submitFeed(main, '6', -25)
    const second = await submitFeed(main, '7.4', -15)
    assert.equal(second.vibration.status, 'insufficient_coverage')
    assert.deepEqual(await h.api('proposals', lead.cookie), [])
    const [third, replay] = await Promise.all([submitFeed(main, '8.3', -5), submitFeed(main, '8.3', -5)])
    const proposalId = third.vibration.proposal
    assert.ok(proposalId)
    assert.deepEqual([third.duplicate, replay.duplicate].sort(), [false, true])
    assert.equal(replay.id, third.id)
    assert.equal(replay.vibration.proposal, proposalId)
    assert.deepEqual(third.created, [], 'a warning does not raise threshold-triggered work')
    assert.equal((await submitFeed(main, '8.7', -3)).vibration.proposal, proposalId, 'one draft through a sustained rise')

    await submitFeed(gaps, '6.5', -50)
    await submitFeed(gaps, '7.5', -15)
    await submitFeed(gaps, '7', -30, { source: 'A different sensor' })
    const partial = await submitFeed(gaps, '8.5', -5)
    assert.deepEqual(partial.vibration, { status: 'insufficient_coverage', proposal: null })
    const missing = await report(gaps)
    assert.match(missing.reason, /Samples are missing/)
    assert.deepEqual(missing.readings.map(row => row.value), ['6.5', '7.5', '8.5'])
    assert.equal((await submitFeed(gaps, '8.8', -2, { quality: 'suspect' })).vibration.status, 'insufficient_coverage')
    assert.match((await report(gaps)).reason, /held for quality/)

    const proposals = await h.api('proposals', lead.cookie)
    assert.equal(proposals.length, 1)
    const [proposal] = proposals
    assert.deepEqual([proposal.id, proposal.kind, proposal.status, proposal.payload.asset, proposal.prepared_by], [proposalId, 'corrective', 'pending', main.asset, lead.id])
    const evidence = proposal.basis.vibration
    assert.deepEqual(evidence.readings.map(reading => [reading.id, reading.takenOn, reading.value, reading.quality]), [
      [first.id, at(-25), '6', 'good'], [second.id, at(-15), '7.4', 'good'], [third.id, at(-5), '8.3', 'good'],
    ])
    assert.deepEqual([evidence.source, evidence.warning, evidence.alarm, evidence.lead.id], [source, '8', '10', lead.id])
    assert.deepEqual(evidence.manual, {
      id: manual.revisionId, title: 'Pump service manual', revision: 1, source: manufacturer,
      sha256: createHash('sha256').update(manualText).digest('hex'), section: manualSection,
    })
    assert.deepEqual(evidence.repairs.map(row => [row.id, row.work.id]), [[later.downtime, later.workOrder], [earlier.downtime, earlier.workOrder]])
    assert.ok(!evidence.repairs.some(row => row.work.id === other.workOrder))
    assert.deepEqual(await h.api('work', lead.cookie), [], 'ingest left the corrective work held for approval')

    const reliabilityPage = await (await h.raw('/app/reliability', { cookie: lead.cookie })).text()
    for (const item of ['Early vibration warning', 'Insufficient coverage', `/app/proposals#proposal-${proposalId}`, `${route}#reading-${third.id}`, `/app/documents/${manual.revisionId}`])
      assert.ok(reliabilityPage.includes(item), item)
    const reviewPage = await (await h.raw('/app/proposals', { cookie: owner })).text()
    for (const item of ['Vibration evidence', 'Comparable repairs', 'Accountable lead', `/app/work/${earlier.workOrder}`, `/app/work/${later.workOrder}`, `/app/documents/${manual.revisionId}`, manualSection, 'Approve and run'])
      assert.ok(reviewPage.includes(item), item)
    const original = await h.raw(`/app/documents/${manual.revisionId}`, { cookie: owner })
    assert.equal(original.status, 200)
    assert.equal(await original.text(), manualText)
    assert.match(await (await h.raw(route, { cookie: lead.cookie })).text(), new RegExp(`id="reading-${third.id}"`))
    assert.equal((await h.raw('/api/gasket/reliability')).status, 401)
    assert.equal((await h.raw('/api/gasket/proposals')).status, 401)
    assert.equal((await h.raw('/app/reliability', { cookie: tech.cookie })).status, 403)
    assert.equal((await h.api('reliability?site=Other%20company', lead.cookie, undefined, 404)).error, 'site_not_found')

    const approval = { proposal: proposalId, hash: proposal.payload_hash, decision: 'approve' }
    await h.api('proposal.decide', tech.cookie, approval, 403)
    assert.equal((await h.api('proposal.decide', lead.cookie, approval, 403)).error, 'own_proposal')
    assert.equal((await h.submit('proposal.decide', owner, approval, '/app/proposals')).searchParams.get('error'), null)
    const approved = (await h.api('proposals', owner)).find(row => row.id === proposalId)
    assert.equal(approved.status, 'approved')
    assert.equal((await h.api(`work/${approved.result_id}`, lead.cookie)).title, 'Investigate rising vibration')
    assert.deepEqual((await h.api('work', lead.cookie)).map(row => row.id), [approved.result_id])
    assert.deepEqual((await submitFeed(main, '10', -1)).vibration, { status: 'at_alarm', proposal: null })

    const laterInstant = instant + 90 * 60_000
    assert.equal((await h.setClockInstant(laterInstant)).status, 204)
    assert.equal((await report(main)).status, 'insufficient_coverage', 'age is checked after ingest as well')
    assert.equal((await submitFeed(main, '4', 76)).vibration.status, 'insufficient_coverage')
    assert.equal((await submitFeed(main, '6', 80)).vibration.status, 'insufficient_coverage')
    const next = await submitFeed(main, '8.4', 85)
    assert.ok(next.vibration.proposal && next.vibration.proposal !== proposalId, 'a fresh recovery sample rearms the watch even when its earlier readings are missing')
    const pending = (await h.api('proposals', owner)).find(row => row.id === next.vibration.proposal)
    const changed = await h.api('document.revise', lead.cookie, { document: manual.document, revision: 1, source: manufacturer, file: file('manual.txt', `${manualText} Updated inspection notes.`, 'text/plain') })
    const needsReview = await report(main)
    assert.deepEqual([needsReview.status, needsReview.manualNeedsReview, needsReview.manual.current, needsReview.proposal], ['early_warning', true, false, null])
    assert.equal((await h.api('proposal.decide', owner, { ...approval, proposal: pending.id, hash: pending.payload_hash }, 409)).error, 'proposal_stale')
    assert.deepEqual((await submitFeed(main, '8.4', 85)).vibration, { status: 'early_warning', proposal: null })
    assert.equal((await h.api('proposal.decide', owner, { ...approval, proposal: pending.id, decision: 'reject', note: 'Review the current manual revision' })).status, 'rejected')
    await h.api('meter.vibration', lead.cookie, watched, 400)
    await h.api('meter.vibration', lead.cookie, { ...watched, manualRevision: changed.revisionId })
    const refreshed = await submitFeed(main, '8.4', 85)
    assert.ok(refreshed.duplicate && refreshed.vibration.proposal && refreshed.vibration.proposal !== pending.id)
    const drafts = await h.api('proposals', owner)
    assert.equal(drafts.find(row => row.id === pending.id).basis.vibration.manual.id, manual.revisionId)
    const refreshedDraft = drafts.find(row => row.id === refreshed.vibration.proposal)
    assert.equal(refreshedDraft.basis.vibration.manual.id, changed.revisionId)
    const correction = await h.api('meter.adjust', lead.cookie, { kind: 'correction', reading: next.id, value: '6.5', reason: 'Verified actual sensor output' })
    assert.equal(correction.vibration.status, 'below_warning')
    assert.equal((await h.api('proposal.decide', owner, { ...approval, proposal: refreshedDraft.id, hash: refreshedDraft.payload_hash }, 409)).error, 'proposal_stale')

    const archived = await submitFeed(main, '8.6', 89)
    assert.ok(archived.vibration.proposal && archived.vibration.proposal !== refreshedDraft.id)
    const before = await h.api(`assets/${main.asset}`, owner)
    const beforeProposals = await h.api('proposals', owner)
    const beforeDraft = beforeProposals.find(row => row.id === archived.vibration.proposal)
    const held = { proposal: beforeDraft.id, hash: beforeDraft.payload_hash, decision: 'approve' }
    const archive = join(h.installation.root, 'exports', 'vibration.rer')
    await h.stop()
    await h.installation.rer('export', '--output', archive)
    const empty = await installation()
    try {
      await empty.rer('import', '--input', archive, '--yes')
      const restored = await harness({ vars: h.vars, installation: empty, clockInstant: laterInstant })
      try {
        const restoredOwner = await restored.signIn(h.vars.OWNER_EMAIL)
        const restoredLead = await restored.reinvite('lead@example.test', restoredOwner)
        assert.equal((await restored.raw('/setup', { cookie: restoredOwner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
        const after = await restored.api(`assets/${main.asset}`, restoredOwner)
        assert.deepEqual(after.vibrationWatches, before.vibrationWatches.map(watch => ({ ...watch, enabled: 0 })))
        assert.deepEqual(after.meters, before.meters)
        const byId = (a, b) => a.id.localeCompare(b.id)
        assert.deepEqual((await restored.api('proposals', restoredOwner)).toSorted(byId), beforeProposals.toSorted(byId))
        const restoredManual = await restored.raw(`/app/documents/${changed.revisionId}`, { cookie: restoredOwner })
        assert.equal(restoredManual.status, 200)
        assert.equal(createHash('sha256').update(await restoredManual.text()).digest('hex'), beforeDraft.basis.vibration.manual.sha256)
        assert.equal((await restored.api(`reliability?asset=${main.asset}`, restoredLead)).vibrationWarnings.length, 0)
        assert.equal((await restored.api('proposal.decide', restoredOwner, held, 409)).error, 'proposal_stale')
        const replay = () => restored.api('meter.feed', restoredLead, { meter: main.meter, source, value: '8.6', takenOn: at(89), unit: 'mm/s' })
        assert.equal((await replay()).vibration, undefined, 'restored feeds cannot stage work before the watch is enabled')
        const watchPage = await (await restored.raw(route, { cookie: restoredLead })).text()
        for (const item of ['Review and enable watch', 'Enable vibration watch', `value="${changed.revisionId}" selected`, `value="${manualSection}"`])
          assert.ok(watchPage.includes(item), item)
        assert.equal((await restored.submit('meter.vibration', restoredLead, { ...watched, manualRevision: changed.revisionId }, route)).searchParams.get('error'), null)
        const enabled = await replay()
        assert.ok(enabled.duplicate && enabled.vibration.proposal && enabled.vibration.proposal !== held.proposal)
        assert.equal((await restored.api('proposal.decide', restoredOwner, held, 409)).error, 'proposal_stale')
      } finally { await restored.close() }
    } finally { await empty.remove() }
  } finally {
    await h.close()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await vibrationWarningJourney()
  console.log('AGENT-001 early vibration warning journey passed')
}
