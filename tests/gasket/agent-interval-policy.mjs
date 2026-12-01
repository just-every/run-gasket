import assert from 'node:assert/strict'
import { createHash, randomUUID, webcrypto } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { harness } from './harness.mjs'
import { accessToken, autonomousPolicy, policyEnvelope, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'

const tool = 'gasket.proposals.apply_interval'
const decisionMeta = 'com.runeditrun/decision'
const errorCode = answer => answer.result?._meta?.['com.runeditrun/error']?.code ?? answer.error?.data?.code

export async function agentIntervalPolicyJourney() {
  const instant = Date.parse('2030-01-15T12:00:00Z')
  const day = days => new Date(instant + days * 86400000).toISOString().slice(0, 10)
  const signer = { issuer: 'https://synthetic-gasket-interval.invalid', installationId: randomUUID(), kid: randomUUID() }
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  signer.privateKey = pair.privateKey
  const key = { ...await webcrypto.subtle.exportKey('jwk', pair.publicKey), kid: signer.kid, alg: 'ES256', use: 'sig' }
  const keys = { [signer.kid]: key }
  const h = await harness({ clockInstant: instant, bindings: {
    RER_OWNER_CLAIM_ISSUER: signer.issuer, RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify(keys),
    RER_BUSINESS_TRUST: JSON.stringify({ v: 1, issuer: signer.issuer, audience: 'self-host', subject: signer.installationId, keys }),
  } })
  try {
    const owner = await h.owner(), api = (path, body, status) => h.api(path, owner, body, status)
    await api('site.configure', { name: 'Synthetic compressor workshop', timezone: 'UTC' })
    const business = 'synthetic-gasket-interval', sub = 'synthetic-interval-owner'
    const lead = { id: 'synthetic-interval-lead', email: 'interval-lead@example.test', name: 'Independent reliability lead', role: 'admin', invite: 1 }
    const maintainer = { id: 'synthetic-interval-maintainer', email: 'interval-maintainer@example.test', name: 'Interval maintainer', role: 'member', invite: 1 }
    const settings = await signJws(signer.privateKey, signer.kid, 'rer-business-settings+jwt', {
      v: 1, iss: signer.issuer, aud: 'self-host', sub: signer.installationId, business, email: h.vars.OWNER_EMAIL,
      owner_id: sub, jti: randomUUID(), iat: instant / 1000, exp: instant / 1000 + 300, rev: 1, values: {}, logo: null, team: [lead, maintainer],
    })
    assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
    const leadCookie = await h.signIn(lead.email), maintainerCookie = await h.signIn(maintainer.email)
    const leadId = (await h.api('me', leadCookie)).id, maintainerId = (await h.api('me', maintainerCookie)).id
    await api('access.give', { email: 'interval-supervisor@example.test', name: 'Interval supervisor', role: 'supervisor' })
    const supervisor = await h.signIn('interval-supervisor@example.test')
    const asset = (await api('asset.create', { tag: 'CMP-1', name: 'Production compressor', location: 'Workshop', category: 'Compressor' })).id
    const peer = (await api('asset.create', { tag: 'CMP-2', name: 'Peer compressor', location: 'Workshop', category: 'Compressor' })).id
    const checklist = (await api('checklist.create', { name: 'Bearing inspections', items: ['Check bearing temperature'] })).id
    const meter = (await api('meter.create', { asset, name: 'Run hours', kind: 'counter', unit: 'h' })).id
    const schedule = (await api('schedule.create', { asset, checklist, meter, title: 'Compressor bearing PM', everyDays: 30,
      everyUnits: '100', firstDue: day(-1), firstDueMeter: '200', assignee: maintainerId })).id
    const { created: [{ id: issued }] } = await api('workorders.generate', {})
    for (const source of ['oem', 'legal', 'site']) {
      await api('interval.limit', { schedule, source, revision: 0, minDays: 7, maxDays: 60, minUnits: '25', maxUnits: '200', reference: `Recorded ${source} bounds` })
    }
    const context = { origin: h.origin, signer, business, consent: randomUUID(), agentId: randomUUID(),
      person: { sub, email: h.vars.OWNER_EMAIL }, surface: { specialist: 'maintenance coordinator', tools: [{ scope: 'proposal.prepare' }, { scope: 'proposal.decide' }, { scope: 'records:read' }] },
      revision: 0, seq: 0, now: () => instant }
    const adopt = async (disposition, approver) => {
      const document = autonomousPolicy()
      document.rules.push({ id: `interval-${disposition}`, class: 'commitment', do: disposition,
        ...(approver ? { approver: [approver], wait: 'PT1H' } : {}) })
      const signed = await policyEnvelope(context, document)
      const response = await h.raw('/api/rer/agent-policy', { body: { policy: signed.policy } })
      assert.equal(response.status, 200, await response.text())
      context.revision = signed.payload.revision
      context.seq = signed.payload.seq
    }
    const call = async (name, args) => {
      const response = await h.raw('/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        headers: { Authorization: `Bearer ${await accessToken(context)}`, 'MCP-Protocol-Version': '2025-11-25', 'Mcp-Method': 'tools/call', 'Mcp-Name': name } })
      assert.equal(response.status, 200)
      return response.json()
    }
    const rollbackPlan = 'Restore 30 days and 100 hours after a fresh review of the follow-up evidence.'
    const payload = { schedule, everyDays: '14', everyUnits: '50', from: day(-7), to: day(-1), peers: peer, rollbackPlan }
    const draft = async (extra = {}) => {
      const answer = await call('gasket.proposals.prepare', { kind: 'interval', reasoning: 'Shorten the interval for bearing checks.',
        payload: { ...payload, ...extra }, idempotency_key: randomUUID() })
      assert.equal(errorCode(answer), undefined)
      const { id, hash } = answer.result.structuredContent
      return { proposal: id, hash, idempotency_key: randomUUID() }
    }
    const readSchedule = async () => (await api('schedules')).find(row => row.id === schedule)
    const readProposal = async args => (await api('proposals')).find(row => row.id === args.proposal)
    const person = async (id, cookie, action = '', body, status = 200) => {
      const response = await h.raw(`/agents/api/approvals/${id}${action}`, { cookie, body })
      const answer = await response.json()
      assert.equal(response.status, status, JSON.stringify(answer))
      return answer.approval
    }
    const hold = async (args, reviewer = leadCookie) => {
      const answer = await call(tool, args)
      assert.equal(answer.result?._meta?.[decisionMeta]?.disposition, 'approval', JSON.stringify(answer))
      assert.deepEqual(answer.result._meta[decisionMeta].classes.map(entry => entry.class), ['commitment'])
      const { id } = answer.result._meta['com.runeditrun/error'].approval
      const view = await person(id, reviewer)
      return { id, view, body: { revision: view.revision, summary_sha256: view.summary_sha256 } }
    }

    const before = await readSchedule(), issuedBefore = await api(`work/${issued}`)
    await adopt('blocked')
    const args = await draft()
    assert.equal(errorCode(await call(tool, args)), 'policy_blocked')
    assert.deepEqual(await readSchedule(), before)
    const native = { proposal: args.proposal, hash: args.hash, decision: 'approve' }
    assert.equal((await h.api('proposal.decide', leadCookie, native, 409)).error, 'interval_policy_approval_required')

    await adopt('autonomous')
    const allowed = await call(tool, { ...args, idempotency_key: randomUUID() })
    assert.deepEqual(allowed.result?.structuredContent, { id: args.proposal, status: 'pending', result: null })
    assert.deepEqual(await readSchedule(), before)

    await adopt('approval', 'sponsor')
    const own = await hold({ ...args, idempotency_key: randomUUID() }, owner)
    assert.equal((await person(own.id, owner, '/approve', own.body)).state, 'refused')
    assert.deepEqual(await readSchedule(), before)

    await adopt('approval', `person:${lead.id}`)
    assert.equal(errorCode(await call(tool, { ...args, hash: '0'.repeat(64), idempotency_key: randomUUID() })), 'proposal_changed')
    const legacy = await api('proposal.prepare', { kind: 'interval', reasoning: 'Consider earlier checks for this bearing.', payload })
    const snapshot = async () => {
      const answer = await call('gasket.workspace.snapshot', {})
      assert.equal(errorCode(answer), undefined)
      return answer.result.structuredContent
    }
    const beforeHold = await snapshot()
    const declined = await hold({ proposal: legacy.id, hash: legacy.hash, idempotency_key: randomUUID() })
    assert.deepEqual(await snapshot(), beforeHold)
    assert.equal((await person(declined.id, leadCookie, '/reject', declined.body)).state, 'rejected')
    const shortcut = await h.api('proposal.decide', leadCookie, { proposal: legacy.id, hash: legacy.hash, decision: 'approve' }, 409)
    assert.equal(shortcut.error, 'interval_policy_approval_required')
    const pendingArgs = { ...args, idempotency_key: randomUUID() }
    const pending = await hold(pendingArgs)
    const { summary } = pending.view
    assert.deepEqual(summary.nativeTarget, { kind: 'schedule', id: schedule })
    assert.ok(summary.items.some(item => item.includes(args.hash)))
    const sourceHash = createHash('sha256').update(JSON.stringify((await readProposal(args)).basis)).digest('hex')
    assert.ok(summary.items.some(item => item.includes(sourceHash)))
    assert.ok(summary.items.some(item => item.includes(`revision ${before.revision}: every 30 days / every 100 meter units → every 14 days / every 50 meter units`)))
    assert.ok(summary.items.some(item => item.includes(issued)))
    assert.ok(summary.items.includes(`Rollback plan: ${rollbackPlan}`))
    assert.match(pending.view.summary_sha256, /^[a-f0-9]{64}$/)
    const page = await h.raw(`/agents/approvals/${pending.id}`, { cookie: leadCookie })
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /Change the PM interval/)
    assert.match(html, /Independent reliability lead|Waiting for/)
    assert.match(html, /Recorded oem bounds/)
    assert.ok(html.includes(rollbackPlan))
    assert.match(await (await h.raw('/app/proposals', { cookie: leadCookie })).text(), /Open Agents approvals/)
    await person(pending.id, maintainerCookie, '', undefined, 403)
    await person(pending.id, owner, '/approve', pending.body, 403)
    await person(pending.id, leadCookie, '/approve', { ...pending.body, summary_sha256: 'changed' }, 409)
    assert.deepEqual(await readSchedule(), before)
    assert.deepEqual(await api(`work/${issued}`), issuedBefore)

    const approved = await person(pending.id, leadCookie, '/approve', pending.body)
    assert.equal(approved.state, 'executed', JSON.stringify(approved))
    const changed = await readSchedule(), saved = await readProposal(args)
    assert.deepEqual([saved.status, saved.decided_by, saved.result_id], ['approved', leadId, schedule])
    assert.deepEqual(changed, { ...before, revision: before.revision + 1, every_days: 14, every_units: '50' })
    assert.deepEqual(await api(`work/${issued}`), issuedBefore)
    const replay = await call(tool, pendingArgs)
    assert.deepEqual(replay.result?.structuredContent, { id: args.proposal, status: 'approved', result: schedule })
    assert.ok(replay.result._meta['com.runeditrun/receipt'].approved_by.includes(leadId))
    assert.equal((await person(pending.id, leadCookie, '/approve', pending.body)).state, 'executed')
    assert.deepEqual(await readSchedule(), changed)
    const audit = (await api('audit?action=schedule')).rows.filter(row => row.action === 'schedule.interval' && row.subject === schedule)
    assert.equal(audit.length, 1)
    assert.equal(audit[0].actor, leadId)

    const stale = await draft({ everyDays: '10', everyUnits: '40' })
    const held = await hold(stale)
    await api('work.cost', { workOrder: issued, category: 'other', amount: '25', note: 'Bearing inspection cost added after review snapshot' })
    const afterCost = await api(`work/${issued}`)
    const refused = await person(held.id, leadCookie, '/approve', held.body)
    assert.deepEqual([refused.state, refused.code], ['refused', 'proposal_stale'])
    assert.equal((await readProposal(stale)).status, 'pending')
    assert.deepEqual(await readSchedule(), changed)
    assert.deepEqual(await api(`work/${issued}`), afterCost)

    await h.api('workorder.results', maintainerCookie, { workOrder: issued, item: ['0'], outcome: ['pass'], note: ['Bearing is cool'] })
    const version = async () => (await api(`work/${issued}`)).version
    await h.api('workorder.submit', maintainerCookie, { workOrder: issued, version: await version() })
    await h.api('workorder.review', supervisor, { workOrder: issued, version: await version(), decision: 'approve' })
    const future = await readSchedule()
    assert.deepEqual([future.next_due_date, future.next_due_meter], [day(13), '250'])
    console.log('AGENT-003 company policy, independent lead decision, future cadence, issued work, replay and stale evidence passed')
  } finally {
    await h.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await agentIntervalPolicyJourney()
