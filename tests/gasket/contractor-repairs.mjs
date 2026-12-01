// BUY-007: pump rebuild through the Work, Purchasing, email and contractor doors.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { harness } from './harness.mjs'
import { png } from './fixtures.mjs'
import { zone } from './clock.mjs'
import { zonedInstant } from '../../src/gasket/dates.ts'

export async function contractorRepairJourney() {
  const start = zonedInstant(zone, '2026-12-03T12:00')
  const h = await harness({ pmGate: true, clockInstant: start })
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'North pump station', timezone: zone })
    const cookies = {}
    for (const [role, name] of [['lead', 'Lena Lead'], ['supervisor', 'Sam Supervisor'], ['maintainer', 'Mo Maintainer']]) {
      const email = `${role}@example.test`
      await h.api('access.give', owner, { name, email, role })
      cookies[role] = await h.signIn(email)
    }
    const { lead, supervisor, maintainer } = cookies
    await h.api('access.give', owner, { name: 'Taylor Supervisor', email: 'taylor@example.test', role: 'supervisor' })
    const contributor = await h.signIn('taylor@example.test')
    const supplierEmail = 'pump-service@example.test'
    const supplier = (await h.api('supplier.save', owner, {
      name: 'Lake Pump Service', contact: 'Casey Lane', email: supplierEmail, phone: '+1 216 555 0164',
      street: '4100 Lakeside Avenue', city: 'Cleveland', state: 'OH', zip: '44114',
      taxTreatment: 'sales_tax', paymentTerms: 'Net 30', leadDays: 2, active: true,
    })).id
    const asset = (await h.api('asset.create', lead, { tag: 'P-101', name: 'Transfer pump', location: 'Pump hall' })).id
    const createWork = async title => (await h.api('workorder.create', lead, { asset, title, due: '2026-12-04', description: 'Private failure diagnosis' })).id
    const work = await createWork('Pump rebuild'), other = await createWork('Inspect electrical controls')
    const workPage = `/app/work/${work}`
    const html = async (path, cookie) => {
      const response = await h.raw(path, { cookie })
      assert.equal(response.status, 200)
      return response.text()
    }
    assert.match(await html(workPage, lead), /Send a repair to a contractor/)
    const approved = {
      workOrder: work, supplier, quote: 'PUMP-Q-304', amount: '1250.00',
      scope: 'Rebuild transfer pump P-101 and provide an alignment and pressure test record.',
      terms: 'Collect from the pump hall and return with guards installed.',
      qualificationExpires: '2026-12-03', insuranceExpires: '2026-12-04',
      accessStarts: '2026-12-03T12:05', accessEnds: '2026-12-03T15:00',
    }
    const approve = (data, status, cookie = lead) => h.api('contractor.quote', cookie, data, status)
    assert.equal((await approve(approved, 403, maintainer)).error, 'forbidden')
    assert.equal((await approve({ ...approved, qualificationExpires: '2026-12-02' }, 409)).error, 'contractor_qualification_expired')
    assert.equal((await approve({ ...approved, insuranceExpires: '2026-12-02' }, 409)).error, 'contractor_insurance_expired')
    await h.submit('contractor.quote', lead, approved, workPage)
    const another = await approve({ ...approved, workOrder: other, quote: 'OTHER-Q', scope: 'Test controls' })
    assert.match(await html('/app/purchasing', lead), /External repairs[\s\S]+Pump rebuild/)
    assert.match(await html(workPage, lead), /Grant contractor access/)
    assert.doesNotMatch(await html(workPage, maintainer), /PUMP-Q-304/)
    const grant = { workOrder: work, revision: 1, grantExpires: '2026-12-03T12:15' }
    await h.api('contractor.grant', supervisor, grant, 403)
    await h.api('contractor.grant', lead, { ...grant, grantExpires: '2026-12-03T15:01' }, 400)
    h.setMailOutcome('rejected')
    const failed = await h.api('contractor.grant', lead, grant)
    assert.equal(failed.delivery, 'failed')
    assert.match(await html(workPage, lead), /Email failed/)
    h.setMailOutcome('accepted')
    assert.equal((await h.api('contractor.grant', lead, grant, 409)).error, 'stale')
    await h.submit('contractor.grant', owner, { ...grant, priorGrant: failed.grant }, workPage)
    assert.match(await html(workPage, lead), /Link sent/)
    const latestLink = quote => {
      const mail = h.mails.findLast(message => message.to.includes(supplierEmail) && message.text.includes(quote))
      return new URL(mail.text.match(/https:\/\/\S+/)[0])
    }
    const link = latestLink('PUMP-Q-304')
    assert.equal((await h.api('contractor.grant', lead, { ...grant, workOrder: other })).delivery, 'sent')
    const base = link.pathname.replace(/\/enter$/, '')
    const entry = link.pathname + link.search
    const form = new URLSearchParams({ proof: link.searchParams.get('proof') })
    assert.equal((await h.raw(entry)).status, 403, 'the approved access window has not started')
    await h.setClockInstant(start + 6 * 60_000)
    assert.equal((await h.raw(entry)).status, 200)
    assert.equal((await h.raw(base)).status, 403, 'a link preview does not create a contractor session')
    const opened = await h.raw(link.pathname, { form })
    assert.equal(opened.status, 303)
    assert.equal(opened.headers.get('location'), base)
    const contractor = opened.headers.getSetCookie()[0].split(';')[0]
    assert.equal((await h.raw(link.pathname, { form })).status, 403, 'the one-time link is spent')
    const portal = await html(base, contractor)
    assert.match(portal, /alignment and pressure test/)
    for (const privateText of ['Private failure diagnosis', 'Inspect electrical controls', 'Main</', 'Internal notes']) assert.equal(portal.includes(privateText), false)
    const otherPath = `/contractor-repairs/${another.id}`
    const otherLink = latestLink('OTHER-Q')
    assert.equal((await h.raw(otherLink.pathname + otherLink.search)).status, 200, 'the other job has a live grant')
    assert.equal((await h.raw(otherLink.pathname, { form })).status, 403, 'this job’s one-time link cannot open the other job')
    assert.equal((await h.raw(otherPath, { cookie: contractor })).status, 403)
    assert.equal((await h.raw(otherPath, { cookie: contractor, body: { revision: 1 } })).status, 403)
    assert.equal((await h.raw(`/api/gasket/work/${work}`, { cookie: contractor })).status, 401)
    assert.equal((await h.raw(`/api/gasket/assets/${asset}/history`, { cookie: contractor })).status, 401)
    assert.equal((await h.raw('/api/gasket/contractor.review', { cookie: contractor, body: { workOrder: work, revision: 1, decision: 'accept' } })).status, 401)

    const review = (revision, decision, reason, cookie = supervisor, status = 200) =>
      h.api('contractor.review', cookie, { workOrder: work, revision, decision, ...(reason ? { reason } : {}) }, status)
    const packet = { minutes: '180', materials: '2 sealed bearings, 1 mechanical seal', reference: 'PUMP-INV-501', amount: '1250.00' }
    const submit = (cookie, data) => h.raw(base, { cookie, form: new URLSearchParams(data) })
    assert.equal((await submit(contractor, { ...packet, revision: '1' })).status, 303)
    assert.equal((await review(2, 'accept', undefined, owner, 403)).error, 'own_work', 'the grant issuer cannot accept')
    assert.equal((await review(2, 'accept', undefined, supervisor, 409)).error, 'contractor_evidence_incomplete')
    assert.equal((await h.api('labor.invoice', owner, { workOrder: work, contractor: 'Lake Pump Service', note: 'Bypass', ...packet }, 409)).error, 'external_repair_requires_acceptance')
    const history = () => h.api(`assets/${asset}/history`, supervisor)
    assert.equal((await history()).events.filter(event => event.kind === 'contractor_invoice').length, 0)
    await h.submit('contractor.review', supervisor, { workOrder: work, revision: '2', decision: 'return', reason: 'Include alignment and pressure test results.' }, workPage)
    assert.match(await html(base, contractor), /Include alignment and pressure test results/)
    await h.setClockInstant(start + 15 * 60_000)
    assert.equal((await h.raw(base, { cookie: contractor })).status, 403, 'an active session ends at the grant expiry')
    assert.equal((await submit(contractor, { ...packet, revision: '3' })).status, 403)
    const grantForm = await html(workPage, lead)
    const priorGrant = grantForm.match(/name="priorGrant" value="([\w-]+)"/)[1]
    assert.equal((await h.api('contractor.grant', lead, { ...grant, priorGrant, revision: 3, grantExpires: '2026-12-03T14:00' })).delivery, 'sent')
    const renewed = latestLink('PUMP-Q-304')
    const reopened = await h.raw(renewed.pathname, { form: new URLSearchParams({ proof: renewed.searchParams.get('proof') }) })
    assert.equal(reopened.status, 303)
    const active = reopened.headers.getSetCookie()[0].split(';')[0]
    assert.equal((await submit(`${active}; ${contributor}`, { ...packet, amount: '1290.00', revision: '3', evidence: 'Alignment in tolerance. Pressure held 30 min.' })).status, 303)
    assert.equal((await review(4, 'accept', undefined, contributor, 403)).error, 'own_work')
    assert.equal((await review(4, 'accept', undefined, supervisor, 409)).error, 'contractor_invoice_mismatch')
    await review(4, 'return', 'Correct the invoice total to the approved quote.')
    const complete = new FormData()
    for (const [key, value] of Object.entries({ ...packet, revision: '5', evidence: 'Alignment in tolerance. Pressure held 30 min.' })) complete.set(key, value)
    complete.set('photo', new Blob([png], { type: 'image/png' }), 'pump-test.png')
    const submitted = await h.raw(base, { cookie: active, form: complete, headers: { accept: 'application/json' } })
    assert.equal(submitted.status, 200)
    const evidence = (await submitted.json()).id
    const file = await h.raw(`/app/contractor-evidence/${evidence}`, { cookie: supervisor })
    assert.equal(file.status, 200)
    assert.equal(file.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), png)
    assert.equal((await h.raw(`${base}/evidence/${evidence}`, { cookie: active })).status, 200)
    assert.equal((await h.raw(`/app/contractor-evidence/${evidence}`, { cookie: active })).status, 303)
    assert.equal((await h.raw(`${otherPath}/evidence/${evidence}`, { cookie: active })).status, 403)
    assert.match(await html(workPage, supervisor), /Earlier submission[\s\S]+1,290/)
    const accept = { workOrder: work, revision: 6, decision: 'accept' }
    const attempts = await Promise.all([
      h.raw('/api/gasket/contractor.review', { cookie: supervisor, body: accept }),
      h.raw('/api/gasket/contractor.review', { cookie: supervisor, body: accept }),
    ])
    assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409])
    const invoices = (await h.api(`work/${work}`, owner)).labor.invoices
    assert.deepEqual(invoices.map(row => [row.reference, row.cents, row.minutes]), [['PUMP-INV-501', 125000, 180]])
    const posted = (await history()).events.filter(event => event.kind === 'contractor_invoice')
    assert.equal(posted.length, 1)
    assert.match(posted[0].what, /PUMP-INV-501 · Lake Pump Service · \$1,250\.00/)
    assert.equal(posted[0].who, 'Sam Supervisor')
    assert.equal((await h.api(`assets/${asset}/history`, maintainer)).events.some(event => event.kind === 'contractor_invoice'), false)
    const assetPage = (await html(`/app/assets/${asset}`, supervisor)).replace(/<[^>]+>/g, '')
    assert.ok(assetPage.includes('Matched contractor invoice PUMP-INV-501'), 'the asset History table shows the matched invoice')
    assert.match(await html('/app/purchasing', lead), /Invoice matched and posted/)
    assert.equal((await h.raw(base, { cookie: active })).status, 403)
  } finally { await h.close() }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await contractorRepairJourney()
  console.log('Contractor pump rebuild journey passed')
}
