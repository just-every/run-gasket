import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { harness } from './harness.mjs'

export async function repairPlanJourney() {
  const day = '2026-10-21'
  const h = await harness({ clockInstant: Date.parse('2026-10-20T16:00:00Z') })
  try {
    const owner = await h.owner()
    const admin = (action, body) => h.api(action, owner, body)
    await admin('site.configure', { name: 'Lake Erie Works', timezone: 'America/New_York' })
    const people = {}
    for (const [key, name, role] of [['lead', 'Quinn Planner', 'lead'], ['maya', 'Maya Chen', 'maintainer'], ['luis', 'Luis Ortega', 'maintainer'], ['ava', 'Ava Unqualified', 'maintainer']]) {
      people[key] = (await admin('access.give', { name, email: `repair-${key}@example.test`, role })).id
    }
    const lead = await h.signIn('repair-lead@example.test'), maya = await h.signIn('repair-maya@example.test')
    await h.signIn('repair-luis@example.test')
    await h.signIn('repair-ava@example.test')
    const asset = (await admin('asset.create', { tag: 'MTR-7', name: 'Drive motor', location: 'Line 2', model: 'M7' })).id
    const work = (await admin('workorder.create', { asset, title: 'Inspect noisy drive motor', due: day, assignee: people.maya })).id
    const finding = (await h.api('finding.record', maya, { workOrder: work, severity: 'high', text: 'Drive motor bearing is noisy and running hot' })).finding
    const procedure = await admin('checklist.create', { name: 'Drive motor bearing procedure', items: ['Confirm repair procedure with the technician', 'Record bearing inspection result'] })
    await admin('safety.publish', { checklist: procedure.id, hazard: 'Unexpected motion', isolation: 'Use the approved site procedure', qualification: 'Site isolation', siteApproved: true })
    const bearing = (await admin('part.create', { number: 'BRG-6205', name: 'Sealed bearing', unit: 'each' })).id
    const otherModel = (await admin('part.create', { number: 'BRG-6300', name: 'Different motor bearing', unit: 'each' })).id
    await admin('part.receive', { part: bearing, quantity: '2' })
    await admin('bom.revise', { asset, part: [bearing, otherModel], quantity: ['2', '1'], modelFrom: ['', 'M8'], tool: ['Bearing puller'] })

    const planning = () => h.api(`planning?from=${day}`, owner)
    const change = async (action, body) => admin(action, { revision: (await planning()).revision, ...body })
    const booking = (person, start, end, kind = 'available') => change('planning.window', {
      member: people[person], starts: `${day}T${start}`, ends: `${day}T${end}`, kind, reason: 'Published shift update',
    })
    const tool = (await change('planning.tool', { name: 'Bearing puller', identifier: 'PULL-2', calibrationDue: '2026-12-01' })).id
    for (const person of ['maya', 'luis', 'ava']) {
      await booking(person, '08:00', '12:00')
      await admin('planning.qualification', { member: people[person], name: 'Bearing repair', expires: '2026-12-01', reference: 'Fixture training record' })
      if (person !== 'ava') await admin('planning.qualification', { member: people[person], name: 'Site isolation', expires: '2026-12-01', reference: 'Fixture site authorization' })
    }
    const otherWork = (await admin('workorder.create', { location: 'Tool crib', title: 'Existing puller booking', due: day, assignee: people.ava })).id
    await admin('workorder.reserve', { workOrder: otherWork, part: bearing, quantity: '1' })
    await change('planning.slot', { workOrder: otherWork, starts: `${day}T08:00`, ends: `${day}T08:30`, tool: [tool] })

    const payload = { finding, checklist: procedure.id, qualification: 'Bearing repair', starts: `${day}T08:00`, ends: `${day}T10:00`, durationMinutes: '90' }
    const reasoning = 'Use the next production shutdown to repair the recorded bearing fault.'
    const prepare = { kind: 'repair', reasoning, payload }
    await h.api('proposal.prepare', maya, prepare, 403)
    assert.equal((await h.raw('/api/gasket/proposal.prepare', { body: prepare })).status, 401)
    const plannedSite = await admin('site.create', { name: 'Future plant', timezone: 'UTC' })
    assert.equal((await h.raw('/api/gasket/proposal.prepare', { cookie: owner, body: prepare, headers: { 'x-gasket-site': plannedSite.id } })).status, 409)
    const workPage = await (await h.raw(`/app/work/${work}`, { cookie: lead })).text()
    assert.ok(workPage.includes(`/app/proposals?finding=${finding}#draft-repair-plan`))
    const preparePage = await (await h.raw(`/app/proposals?finding=${finding}`, { cookie: lead })).text()
    assert.ok(preparePage.includes(`value="${finding}" selected`))
    for (const label of ['Draft a repair plan', 'Recorded fault', 'Drive motor bearing is noisy', 'Repair procedure', 'Window starts']) assert.ok(preparePage.includes(label), label)
    const made = await h.submit('proposal.prepare', lead, { kind: 'repair', reasoning, ...payload }, '/app/proposals')
    assert.equal(made.searchParams.get('notice'), 'Saved.')
    const proposals = () => h.api('proposals', owner)
    const [original] = await proposals()
    const plan = original.basis
    assert.equal(original.kind, 'repair')
    assert.equal(plan.fault.id, finding)
    assert.equal(plan.procedure.revisionId, procedure.revision)
    assert.equal(plan.bom.revision, 1)
    assert.deepEqual([plan.slot.technician.id, plan.slot.tools[0].id, plan.slot.starts, plan.slot.ends], [people.luis, tool, `${day}T08:30`, `${day}T10:00`])
    assert.deepEqual(plan.parts.map(line => [line.chosen.id, line.quantity, line.available, line.shortage]), [[bearing, '2', '1', '1']])
    assert.deepEqual(plan.purchaseDraft.lines, [{ part: bearing, description: 'BRG-6205 · Sealed bearing', quantity: '1', unit: 'each' }])
    assert.equal((await h.api('purchasing', owner)).requests.length, 0)
    const reviewPage = await (await h.raw('/app/proposals', { cookie: owner })).text()
    for (const label of ['Drive motor bearing procedure, revision 1', 'Record bearing inspection result', 'Bearing puller', 'Luis Ortega', 'Purchase request draft', 'BRG-6205', 'Approve plan']) assert.ok(reviewPage.includes(label), label)
    const decision = { proposal: original.id, decision: 'approve', hash: original.payload_hash }
    assert.equal((await h.api('proposal.decide', lead, decision, 403)).error, 'own_proposal')
    assert.equal((await h.api('proposal.decide', owner, { ...decision, hash: 'different-hash' }, 409)).error, 'proposal_changed')

    await booking('luis', '08:30', '10:00', 'absent')
    const stale = await h.submit('proposal.decide', owner, decision, '/app/proposals')
    assert.equal(stale.searchParams.get('error'), 'proposal_stale')
    assert.equal((await proposals()).find(row => row.id === original.id).status, 'pending')
    assert.equal((await h.api('purchasing', owner)).requests.length, 0)
    const replacement = await h.api('proposal.prepare', lead, prepare)
    assert.equal((await proposals()).find(row => row.id === replacement.id).basis.slot.technician.id, people.maya)
    await admin('proposal.decide', { ...decision, proposal: replacement.id, hash: replacement.hash })
    assert.equal((await proposals()).find(row => row.id === replacement.id).status, 'approved')
    assert.equal((await planning()).work.find(row => row.id === work).starts, null, 'plan approval does not claim a slot')
    await admin('workorder.reserve', { workOrder: work, part: bearing, quantity: '1' })

    const supplier = (await admin('supplier.save', { name: 'Bearing Supply', contact: 'Dina Morris', email: 'orders@example.test', phone: '216 555 0164', street: '4100 Lakeside Avenue', city: 'Cleveland', state: 'OH', zip: '44114', taxTreatment: 'sales_tax', paymentTerms: 'Net 30', leadDays: 2, active: true })).id
    const costCenter = (await admin('costcenter.save', { code: 'MAINT', name: 'Plant maintenance', active: true })).id
    const purchasePath = `/app/purchasing?repairPlan=${replacement.id}`
    const approvedPage = await (await h.raw('/app/proposals', { cookie: owner })).text()
    assert.ok(approvedPage.includes(purchasePath))
    const draftPage = await h.raw(purchasePath, { cookie: owner })
    assert.equal(draftPage.status, 200)
    const draftHtml = await draftPage.text()
    assert.match(draftHtml, /name="description" value="BRG-6205 · Sealed bearing"/)
    assert.match(draftHtml, /name="quantity" value="1"/)
    assert.ok(draftHtml.includes('Bearing Supply · 2 calendar days'))
    assert.equal((await h.api('purchasing', owner)).requests.length, 0)
    const { asset: requestAsset, workOrder, reason, lines } = plan.purchaseDraft
    const { id: purchaser } = await h.api('me', owner)
    const requested = await h.submit('requisition.request', owner, {
      supplier, purchaser, costCenter, asset: requestAsset, workOrder, reason,
      kind: ['part'], description: lines.map(line => line.description), quantity: lines.map(line => line.quantity), unit: lines.map(line => line.unit),
    }, '/app/requisitions/{id}')
    const requisition = await h.api(requested.pathname.replace('/app/', ''), owner)
    assert.equal(requisition.status, 'pending')
    assert.deepEqual(requisition.lines.map(line => [line.description, line.quantity]), [['BRG-6205 · Sealed bearing', '1']])
    assert.equal((await h.api('purchase-orders', owner)).length, 0)
    await booking('maya', '08:30', '10:00', 'absent')
    assert.equal((await h.raw(purchasePath, { cookie: owner })).status, 409, 'a changed resource also fences reopening the approved draft')
  } finally {
    await h.close()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await repairPlanJourney()
  console.log('AGENT-002 fault-to-repair planning journey passed')
}
