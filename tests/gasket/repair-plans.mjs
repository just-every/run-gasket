import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { harness } from './harness.mjs'
import { installation } from './installation.mjs'

export async function repairPlanJourney() {
  const day = '2026-10-21'
  const h = await harness({ clockInstant: Date.parse('2026-10-20T16:00:00Z') })
  try {
    const owner = await h.owner()
    const admin = (action, body) => h.api(action, owner, body)
    await admin('site.configure', { name: 'Lake Erie Works', timezone: 'America/New_York' })
    const people = {}
    for (const [key, name, role] of [['lead', 'Quinn Planner', 'lead'], ['maya', 'Maya Chen', 'maintainer'], ['luis', 'Luis Ortega', 'maintainer'], ['ava', 'Ava Unqualified', 'maintainer'], ['ben', 'Ben Unqualified', 'maintainer'], ['aaron', 'Aaron Outside Crew', 'maintainer']]) {
      people[key] = (await admin('access.give', { name, email: `repair-${key}@example.test`, role })).id
    }
    const lead = await h.signIn('repair-lead@example.test'), maya = await h.signIn('repair-maya@example.test')
    await h.signIn('repair-luis@example.test')
    await h.signIn('repair-ava@example.test')
    await h.signIn('repair-ben@example.test')
    await h.signIn('repair-aaron@example.test')
    const asset = (await admin('asset.create', { tag: 'MTR-7', name: 'Drive motor', location: 'Line 2', model: 'M7' })).id
    const team = (await admin('team.create', { name: 'Motor crew', trade: 'Mechanical', member: [people.maya, people.luis, people.ava, people.ben] })).id
    const inspection = (await admin('checklist.create', { name: 'Drive motor inspection', items: ['Check for bearing noise'] })).id
    await admin('schedule.create', { asset, checklist: inspection, title: 'Inspect noisy drive motor', everyDays: 30, firstDue: day, assignee: people.maya, team, tool: ['Torque wrench'] })
    const work = (await admin('workorders.generate', {})).created[0].id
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
    const wrench = (await change('planning.tool', { name: 'Torque wrench', identifier: 'WR-1', calibrationDue: '2026-12-01' })).id
    await change('planning.requirements', { workOrder: work, qualifications: 'Motor rebuild' })
    for (const person of ['maya', 'luis', 'ava', 'ben', 'aaron']) {
      await booking(person, '08:00', '12:00')
      await admin('planning.qualification', { member: people[person], name: 'Bearing repair', expires: '2026-12-01', reference: 'Fixture training record' })
      await admin('planning.qualification', { member: people[person], name: 'Site isolation', expires: person === 'ava' ? day : '2026-12-01', reference: 'Fixture site authorization' })
      if (person !== 'ben') await admin('planning.qualification', { member: people[person], name: 'Motor rebuild', expires: '2026-12-01', reference: 'Fixture workshop training' })
    }
    const otherWork = (await admin('workorder.create', { location: 'Tool crib', title: 'Existing puller booking', due: day, assignee: people.ava })).id
    await admin('workorder.reserve', { workOrder: otherWork, part: bearing, quantity: '1' })
    await change('planning.slot', { workOrder: otherWork, starts: `${day}T08:00`, ends: `${day}T08:30`, tool: [tool] })

    const payload = { finding, checklist: procedure.id, qualification: 'bearing REPAIR', starts: `${day}T08:00`, ends: `${day}T10:00`, durationMinutes: '90' }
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
    assert.deepEqual(plan.slot.tools.map(row => row.id), [tool, wrench])
    assert.deepEqual(plan.slot.technician.qualifications.map(row => row.qualification), ['Bearing repair', 'Motor rebuild', 'Site isolation'])
    assert.deepEqual(plan.parts.map(line => [line.chosen.id, line.quantity, line.available, line.shortage]), [[bearing, '2', '1', '1']])
    assert.deepEqual(plan.purchaseDraft.lines, [{ part: bearing, description: 'BRG-6205 · Sealed bearing', quantity: '1', unit: 'each' }])
    assert.equal((await h.api('purchasing', owner)).requests.length, 0)
    const reviewPage = await (await h.raw('/app/proposals', { cookie: owner })).text()
    for (const label of ['Drive motor bearing procedure, revision 1', 'Record bearing inspection result', 'Safety prerequisite, revision 1', 'Bearing puller', 'Luis Ortega', 'Purchase request draft', 'BRG-6205', 'Approve plan']) assert.ok(reviewPage.includes(label), label)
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
    const draftHtml = (await draftPage.text()).replace(/<\/?g-(?:id|t)>/g, '')
    const controls = ['Parts to request', 'Bearing Supply · 2 calendar days', 'Submit requisition', 'BRG-6205 · Sealed bearing']
    for (const control of controls) assert.ok(draftHtml.includes(control), `Purchasing draft shows ${control}`)
    assert.ok(draftHtml.includes('<td data-label="Quantity"><div class="gk-cell">1</div></td>'))
    assert.ok(draftHtml.includes(`name="repairPlan" value="${replacement.id}"`))
    assert.equal((await h.api('purchasing', owner)).requests.length, 0)
    const { id: purchaser } = await h.api('me', owner)
    const purchase = { supplier, purchaser, costCenter, repairPlan: replacement.id, batch: '1' }
    await h.api('requisition.request', maya, purchase, 403)
    const absent = await booking('maya', '08:30', '10:00', 'absent')
    assert.equal((await h.raw(purchasePath, { cookie: owner })).status, 409, 'a changed resource fences reopening the approved draft')
    const staleRequest = await h.submit('requisition.request', owner, purchase, '/app/requisitions/{id}')
    assert.equal(staleRequest.searchParams.get('error'), 'proposal_stale', 'a form already open also rechecks the plan')
    assert.equal((await h.api('purchasing', owner)).requests.length, 0)
    await change('planning.window.remove', { id: absent.id, reason: 'Absence cancelled' })
    const requested = await h.submit('requisition.request', owner, purchase, '/app/requisitions/{id}')
    const requisition = await h.api(requested.pathname.replace('/app/', ''), owner)
    assert.equal(requisition.status, 'pending')
    assert.deepEqual([requisition.asset_id, requisition.work_order_id], [asset, work])
    assert.deepEqual(requisition.lines.map(line => [line.description, line.quantity]), [['BRG-6205 · Sealed bearing', '1']])
    assert.equal((await h.api('requisition.request', owner, purchase, 409)).error, 'purchase_draft_submitted')
    assert.equal((await h.api('purchasing', owner)).requests.length, 1)
    assert.equal((await h.api('purchase-orders', owner)).length, 0)
    await h.api('workorder.issue', maya, { workOrder: work, part: bearing, quantity: '1' })
    const issued = await h.api('proposal.prepare', lead, prepare)
    assert.equal((await proposals()).find(row => row.id === issued.id).basis.parts[0].shortage, '1', 'the bearing already issued to this work covers one unit')

    const retired = await change('planning.retire', { kind: 'qualification', member: people.luis, name: 'Bearing repair', reason: 'Replaced training program' })
    const preview = await h.api(`record-erasure-preview?kind=qualification&id=${retired.id}`, owner)
    assert.equal(preview.eligible, false)
    assert.equal(preview.dependencies.repairPlans, 1)
    assert.equal((await h.api('qualification.erase', owner, { id: retired.id, revision: preview.revision, confirm: true }, 409)).error, 'qualification_retained')

    const sorted = rows => rows.sort((a, b) => a.id.localeCompare(b.id))
    const before = sorted(await proposals())
    await h.stop()
    const archive = join(h.installation.root, 'exports', 'repair.rer')
    await h.installation.rer('export', '--output', archive)
    const empty = await installation()
    try {
      await empty.rer('import', '--input', archive, '--yes')
      const restored = await harness({ vars: h.vars, installation: empty, clockInstant: h.clockInstant })
      try {
        const restoredOwner = await restored.signIn(h.vars.OWNER_EMAIL)
        assert.equal((await restored.raw('/setup', { cookie: restoredOwner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
        assert.deepEqual(sorted(await restored.api('proposals', restoredOwner)), before)
        assert.deepEqual(await restored.api(requested.pathname.replace('/app/', ''), restoredOwner), requisition)
        const restoredPage = await (await restored.raw(purchasePath, { cookie: restoredOwner })).text()
        assert.ok(restoredPage.includes(`href="${requested.pathname}">Open the submitted requisition`), 'the purchase draft link survives restore')
      } finally { await restored.close() }
    } finally { await empty.remove() }
  } finally {
    await h.close()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await repairPlanJourney()
  console.log('AGENT-002 fault-to-repair planning journey passed')
}
