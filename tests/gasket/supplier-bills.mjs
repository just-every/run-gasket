// BUY-005: exercise the PO panel, form posts, private JSON and accounting CSV.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { harness } from './harness.mjs'
import { installation } from './installation.mjs'

export async function supplierBillsJourney(h, cookie) {
  const today = (await h.api('me', cookie.owner)).today
  const supplier = (await h.api('supplier.save', cookie.owner, {
    name: 'West Shore Industrial', contact: 'Marisol Diaz', email: 'billing@west-shore.example.test',
    phone: '216-555-0183', street: '3300 Main Avenue', city: 'Cleveland', state: 'OH', zip: '44113',
    taxTreatment: 'sales_tax', paymentTerms: 'Net 30', leadDays: 4, active: true,
  })).id
  const costCenter = (await h.api('costcenter.save', cookie.owner, { code: 'BUY-005', name: 'Drive maintenance', active: true })).id
  const part = (await h.api('part.create', cookie.lead, { number: 'BILL-6205', name: 'Drive bearing', unit: 'each' })).id
  const facts = { supplier, costCenter, deliveryOn: today, taxTreatment: 'sales_tax', kind: ['part'],
    description: ['Drive bearings'], quantity: ['10'], unit: ['each'], unitPrice: ['10'], freight: '5', salesTax: '10', reason: 'Drive rebuild' }
  const { id: order, revisionId } = await h.api('purchase.save', cookie.owner, facts)
  await h.api('purchase.approve', cookie.sam, { order, revision: 1 })

  const page = `/app/purchase-orders/${order}`
  const html = async who => (await h.raw(page, { cookie: cookie[who] })).text()
  const panel = async who => (await html(who)).match(/<section[^>]+id="supplier-bills"[\s\S]*?<\/section>/)?.[0] ?? ''
  const panelText = async who => (await panel(who)).replace(/<[^>]+>/g, '')
  const read = (who = 'owner', status = 200) => h.api(`purchase-orders/${order}/bills`, cookie[who], undefined, status)
  const receive = { order, revisionId, externalId: 'WS-DEL-1', freight: '3.00', salesTax: '6.00',
    lines: [{ line: 0, part, quantity: '4', bin: 'Shelf A' }, { line: 0, part, quantity: '2', quarantine: '2', bin: 'Inspection' }] }
  const first = (await h.api('receipt.receive', cookie.lead, receive)).receipt
  const second = (await h.api('receipt.receive', cookie.lead, {
    ...receive, externalId: 'WS-DEL-2', freight: '1.50', salesTax: '3.00', lines: [{ line: 0, part, quantity: '3', bin: 'Shelf B' }],
  })).receipt
  assert.equal((await h.api(`purchase-orders/${order}/receipts`, cookie.lead)).revisions[0].lines[0].outstanding, '1')
  assert.match(await panelText('owner'), /Record bill for receipt WS-DEL-1 · revision 1/)
  assert.match(await panelText('owner'), /Record bill for receipt WS-DEL-2 · revision 1/)
  assert.doesNotMatch(await panelText('sam'), /Record bill for receipt/)
  assert.equal(await panel('lead'), '')
  assert.equal(await panel('max'), '')
  await read('lead', 403)
  await read('max', 403)
  await read('missing', 401)

  const firstPayload = { receipt: first, invoiceNumber: 'WS-INV-1', invoiceDate: today, freight: '3.00',
    lines: [{ line: 0, quantity: '6', unitPrice: '10.00', salesTax: '6.00' }] }
  await h.api('purchase.bill.record', undefined, firstPayload, 401)
  await h.api('purchase.bill.record', cookie.sam, firstPayload, 403)
  await h.api('purchase.bill.record', cookie.lead, firstPayload, 403)
  assert.equal((await h.api('purchase.bill.record', cookie.owner, { ...firstPayload, currency: 'CAD' }, 400)).error, 'usd_only')
  const saved = await h.submit('purchase.bill.record', cookie.owner, {
    receipt: first, invoiceNumber: firstPayload.invoiceNumber, invoiceDate: today, freight: '3.00',
    line: ['0'], quantity: ['6'], unitPrice: ['10.00'], salesTax: ['6.00'],
  }, page)
  assert.equal(saved.searchParams.has('error'), false, saved.search)
  const [matched] = await read()
  assert.deepEqual([matched.receipt_id, matched.revision_id, matched.approved, matched.match.total], [first, revisionId, true, 6900])
  assert.deepEqual(matched.match.lines[0].differences, [])
  assert.match(await panelText('owner'), /Automatic approval · all values match/)
  assert.deepEqual(await h.api('purchase.bill.record', cookie.owner, firstPayload), { id: order, bill: matched.id, replayed: true })
  await h.api('purchase.bill.record', cookie.owner, { ...firstPayload, invoiceNumber: 'WS-INV-DUP' }, 409)

  // A newer PO revision must not change the price or tax used by either receipt.
  await h.api('purchase.save', cookie.owner, { ...facts, order, revision: 1, unitPrice: ['21'], salesTax: '21' })
  const secondPayload = { receipt: second, invoiceNumber: 'WS-INV-2', invoiceDate: today, freight: '1.50',
    lines: [{ line: 0, quantity: '2', unitPrice: '11.00', salesTax: '2.20' }] }
  await h.api('purchase.bill.record', cookie.owner, { ...secondPayload, invoiceNumber: 'ws-inv-1' }, 409)
  const attempts = await Promise.all([0, 1].map(() => h.api('purchase.bill.record', cookie.owner, secondPayload)))
  assert.deepEqual(attempts.map(result => result.replayed).sort(), [false, true])
  assert.equal(attempts[0].bill, attempts[1].bill)
  const pending = (await read()).find(bill => bill.receipt_id === second)
  assert.deepEqual([pending.revision_id, pending.approved, pending.match.lines[0].approvedPrice], [revisionId, false, 1000])
  assert.deepEqual(pending.match.lines[0].differences, ['Quantity', 'Unit price', 'Sales tax'])
  const download = (bill, who = 'owner', options = {}) => h.raw(`/app/purchase-bills/${bill.id}.csv`, { cookie: cookie[who], ...options })
  const secondReceipt = await h.api(`receipts/${second}`, cookie.lead)
  const secondReturn = { receiptLine: secondReceipt.lines[0].id, kind: 'return', source: 'usable', quantity: '3',
    identity: 'ws-return-705', reason: 'Wrong stock returned in full' }
  const returnAttempts = await Promise.all([0, 1].map(() => h.api('receipt.inspect', cookie.lead, secondReturn)))
  assert.equal(returnAttempts[0].event, returnAttempts[1].event)
  assert.equal(returnAttempts.filter(result => result.replayed).length, 1)
  const [pendingCredit] = (await read()).find(bill => bill.id === pending.id).credits
  assert.deepEqual([pendingCredit.id, pendingCredit.quantity, pendingCredit.amount], [returnAttempts[0].event, 2000, 2200],
    'The return credit is capped at the billed quantity')
  assert.equal((await download(pending)).status, 409)
  assert.doesNotMatch(await panel('owner'), new RegExp(`/app/purchase-bills/${pending.id}`))
  assert.match(await panelText('sam'), /Accounting download is held/)
  assert.match(await panelText('sam'), /Approve discrepancy/)

  const firstReceipt = await h.api(`receipts/${first}`, cookie.lead)
  const line = firstReceipt.lines.find(row => row.quarantine === '2')
  const returnPayload = { receiptLine: line.id, kind: 'return', source: 'quarantine', quantity: '1',
    identity: 'ws-return-704', reason: 'Cracked seal returned under RMA-704' }
  const returned = await h.submit('receipt.inspect', cookie.lead, returnPayload, page)
  assert.equal(returned.searchParams.has('error'), false, returned.search)
  const afterReturn = (await read()).find(bill => bill.id === matched.id)
  assert.equal(afterReturn.credits.length, 1)
  const [credit] = afterReturn.credits
  assert.deepEqual([credit.receiptLine, credit.quantity, credit.amount, credit.tax, credit.freight], [line.id, 1000, 1000, 100, 50])
  assert.deepEqual(await h.api('receipt.inspect', cookie.lead, returnPayload), { id: order, receipt: first, event: credit.id, replayed: true })
  await h.api('receipt.inspect', cookie.lead, { ...returnPayload, reason: 'Different return' }, 409)
  assert.equal((await h.api('receipt.receive', cookie.lead, receive)).replayed, true)
  assert.equal((await read()).length, 2)
  assert.deepEqual((await read()).find(bill => bill.id === matched.id).credits, [credit])
  assert.match(await panelText('owner'), /Download approved bill and linked credits \(CSV\)/)

  const approval = { bill: pending.id, reason: 'Supplier confirmed the reduced quantity and adjusted rate' }
  await h.api('purchase.bill.approve', cookie.lead, approval, 403)
  await h.api('purchase.bill.approve', cookie.owner, approval, 403)
  await h.api('purchase.bill.approve', cookie.sam, { ...approval, reason: '' }, 400)
  const approved = await h.submit('purchase.bill.approve', cookie.sam, approval, page)
  assert.equal(approved.searchParams.has('error'), false, approved.search)
  await h.api('purchase.bill.approve', cookie.sam, { ...approval, reason: 'Attempt to rewrite the decision' }, 409)
  assert.match(await panelText('owner'), new RegExp(approval.reason))
  const final = (await read()).find(bill => bill.id === pending.id)
  assert.deepEqual([final.approved, final.approval_reason, final.approved_by], [true, approval.reason, (await h.api('me', cookie.sam)).id])
  const audit = (await h.api('audit?action=bill.approve', cookie.owner)).rows.find(row => row.subject === order)
  assert.equal(JSON.parse(audit.detail).reason, approval.reason)

  const approvedDownload = await download(pending, 'sam')
  assert.equal(approvedDownload.status, 200)
  const approvedCsv = await approvedDownload.text()
  assert.match(approvedCsv, /,WS-INV-2,.*?,USD,1,Drive bearings,each,2,1100,2200,220,150,2570,/)
  assert.match(approvedCsv, new RegExp(`Credit,${pendingCredit.id},${pending.id},WS-INV-2,.*?,USD,1,Drive bearings,each,-2,1100,-2200,-220,-150,-2570,`))
  assert.equal((await download(matched, 'missing')).status, 303)
  assert.equal((await download(matched, 'max')).status, 403)
  assert.equal((await download(matched, 'lead')).status, 403)
  const otherSite = { cookie: cookie.owner, headers: { 'x-gasket-site': 'other-company' } }
  for (const [path, body] of [
    [page], [`/app/purchase-bills/${matched.id}.csv`], [`/api/gasket/purchase-orders/${order}/bills`],
    ['/api/gasket/purchase.bill.record', firstPayload], ['/api/gasket/purchase.bill.approve', approval],
  ]) assert.equal((await h.raw(path, { ...otherSite, body })).status, 404)
  const csv = await download(matched)
  assert.equal(csv.status, 200)
  assert.match(csv.headers.get('content-disposition'), /^attachment; filename="supplier-bill-/)
  assert.equal(csv.headers.get('cache-control'), 'private, no-store')
  const matchedCsv = await csv.text()
  const [header, billed, credited, end] = matchedCsv.split('\r\n')
  assert.match(header, /^Type,Document ID,Linked bill ID,.*Cost center/)
  assert.match(billed, new RegExp(`^Bill,${matched.id},,WS-INV-1,.*,${costCenter},BUY-005,.*?,USD,1,Drive bearings,each,6,1000,6000,600,300,6900,,`))
  assert.match(credited, new RegExp(`^Credit,${credit.id},${matched.id},WS-INV-1,.*?,USD,1,Drive bearings,each,-1,1000,-1000,-100,-50,-1150,${line.id},`))
  assert.equal(end, '')
  return { order, firstPayload, returnPayload, matched, pending, credit, matchedCsv, approvedCsv }
}

async function checkRestore(h, cookie, source) {
  const { order, firstPayload, returnPayload, matched, pending, credit, matchedCsv, approvedCsv } = source
  const view = `purchase-orders/${order}/bills`
  const before = await h.api(view, cookie.owner)
  const csv = id => `/app/purchase-bills/${id}.csv`
  assert.equal(credit.date, '2026-10-21')
  await h.api('site.configure', cookie.owner, { name: 'West Shore Maintenance', timezone: 'UTC' })
  assert.equal((await h.api('me', cookie.owner)).today, '2026-10-22')
  assert.equal(await (await h.raw(csv(matched.id), { cookie: cookie.owner })).text(), matchedCsv)

  await h.stop()
  const archive = join(h.installation.root, 'exports', 'supplier-bills.rer')
  await h.installation.rer('export', '--output', archive)
  const empty = await installation()
  try {
    await empty.rer('import', '--input', archive, '--yes')
    const restored = await harness({ vars: h.vars, installation: empty, clockInstant: h.clockInstant })
    try {
      const owner = await restored.signIn(h.vars.OWNER_EMAIL)
      const lead = await restored.signIn('lead@example.test')
      assert.equal((await restored.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
      assert.deepEqual(await restored.api(view, owner), before)
      for (const [id, expected] of [[matched.id, matchedCsv], [pending.id, approvedCsv]]) {
        const response = await restored.raw(csv(id), { cookie: owner })
        assert.equal(response.status, 200)
        assert.equal(await response.text(), expected)
      }
      assert.deepEqual(await restored.api('purchase.bill.record', owner, firstPayload), { id: order, bill: matched.id, replayed: true })
      assert.deepEqual(await restored.api('receipt.inspect', lead, returnPayload), { id: order, receipt: matched.receipt_id, event: credit.id, replayed: true })
      assert.deepEqual(await restored.api(view, owner), before)
    } finally { await restored.close() }
  } finally { await empty.remove() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const h = await harness({ clockInstant: Date.parse('2026-10-22T01:00:00Z') })
  try {
    const cookie = { owner: await h.owner() }
    await h.api('site.configure', cookie.owner, { name: 'West Shore Maintenance', timezone: 'America/New_York' })
    for (const [key, role] of [['lead', 'lead'], ['max', 'maintainer'], ['sam', 'supervisor']]) {
      await h.api('access.give', cookie.owner, { name: `Bill test ${key}`, email: `${key}@example.test`, role })
      cookie[key] = await h.signIn(`${key}@example.test`)
    }
    const source = await supplierBillsJourney(h, cookie)
    await checkRestore(h, cookie, source)
    console.log('BUY-005 supplier bill matching, discrepancy approval, credits, replay and restore passed')
  } finally { await h.close() }
}
