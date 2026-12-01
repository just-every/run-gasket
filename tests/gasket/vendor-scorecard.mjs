// BUY-008 through the purchase and receiving APIs, Vendor follow-up page and its CSV download.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import * as XLSX from 'xlsx/xlsx.mjs'
import { daysBetween, today as siteDay } from '../../src/gasket/dates.ts'
import { harness } from './harness.mjs'

export async function vendorScorecardJourney() {
  const zone = 'Australia/Sydney'
  // The pinned Worker exposes its clock controls through the PM test gate.
  const h = await harness({ clockInstant: Date.parse('2026-01-29T21:00:00Z'), pmGate: true })
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Great Lakes Manufacturing', timezone: zone })
    const signIn = async (name, role) => {
      const email = `${role}@example.test`
      await h.api('access.give', owner, { name, email, role })
      return h.signIn(email)
    }
    const reviewer = await signIn('Rosa Alvarez', 'supervisor')
    const stores = await signIn('Mara Chen', 'lead')
    const maintainer = await signIn('Luis Ortega', 'maintainer')
    const costCenter = (await h.api('costcenter.save', owner, { code: 'BUY-008', name: 'Receiving', active: true })).id
    const part = (await h.api('part.create', stores, { number: 'SC-6205', name: 'Sealed bearing', unit: 'each' })).id
    const supplier = async (name, email, revision = {}) => (await h.api('supplier.save', owner, {
      name, email, contact: 'Sales desk', phone: '+1 216 555 0177', street: '2200 Superior Avenue',
      city: 'Cleveland', state: 'OH', zip: '44114', taxTreatment: 'sales_tax', paymentTerms: 'Net 30', leadDays: 3, active: true, ...revision,
    })).id
    const bearings = await supplier('Bearing Works, Inc.', 'orders@bearing.example.test')
    const drives = await supplier('Drive Supply', 'orders@drive.example.test')
    const createOrder = async (supplier, deliveryOn, { send = true, quantity = '10' } = {}) => {
      const facts = { supplier, costCenter, deliveryOn, taxTreatment: 'sales_tax', kind: ['part'], description: ['Sealed bearing'],
        quantity: [quantity], unit: ['each'], unitPrice: ['5.00'], reason: 'Replace worn drive bearings' }
      const order = (await h.api('purchase.save', owner, facts)).id
      await h.api('purchase.approve', reviewer, { order, revision: 1 })
      if (send) await h.api('purchase.send', owner, { order, revision: 1 })
      return { order, facts, revisionId: (await h.api(`purchase-orders/${order}`, owner)).current.id }
    }
    const bearingOrder = await createOrder(bearings, '2026-02-01')
    const driveOrder = await createOrder(drives, '2026-02-02')
    const receive = async ({ order, revisionId }, externalId, lines) =>
      (await h.api('receipt.receive', stores, { order, revisionId, externalId, lines: lines.map(line => ({ line: 0, part, ...line })) })).receipt
    const setClock = async instant => assert.equal((await h.setClockInstant(Date.parse(instant))).status, 204)
    const pageUrl = '/app/vendor-follow-up', csvUrl = `${pageUrl}.csv`

    await setClock('2026-01-31T12:45:00Z') // Jan 31, 11:45 pm at the site.
    const january = await receive(driveOrder, 'DS-JAN', [{ quantity: '2', quarantine: '1', bin: 'Hold B1' }])
    await setClock('2026-01-31T13:15:00Z') // Feb 1, 12:15 am at the site.
    const first = await receive(bearingOrder, 'BW-FIRST', [
      { quantity: '2', quarantine: '1', bin: 'Hold A1', lot: 'Damaged carton' },
      { quantity: '2', bin: 'A2', lot: 'Sound carton' },
    ])
    const driveFirst = await receive(driveOrder, 'DS-FIRST', [{ quantity: '3', bin: 'B2' }])
    const atMonthBoundary = await h.raw(pageUrl, { cookie: reviewer })
    assert.equal(atMonthBoundary.status, 200)
    assert.match(await atMonthBoundary.text(), /name="month" value="2026-02"/)
    // An edited promise must never change the dates on receipts for the submitted revision.
    await h.api('purchase.save', owner, { ...bearingOrder.facts, order: bearingOrder.order, revision: 1, deliveryOn: '2026-02-05' })
    await setClock('2026-02-03T01:00:00Z')
    await receive(bearingOrder, 'BW-SECOND', [{ quantity: '6', bin: 'A2' }])
    await receive(driveOrder, 'DS-SECOND', [{ quantity: '5', bin: 'B2' }])
    await supplier('Drive Supply LLC', 'orders@drive.example.test', { supplier: drives, revision: 1 })
    const unsentOrder = await createOrder(drives, '2026-02-03', { send: false, quantity: '1' })
    await receive(unsentOrder, 'DS-LOCAL', [{ quantity: '1', bin: 'B2' }])
    await setClock('2026-02-03T02:00:00Z')
    await h.api('purchase.send', owner, { order: unsentOrder.order, revision: 1 })

    const readReceipt = receipt => h.api(`receipts/${receipt}`, stores)
    const inspect = (receiptLine, quantity, source = 'quarantine') => h.api('receipt.inspect', stores, { receiptLine, quantity,
      kind: 'return', source, reason: 'Damaged packaging returned to supplier' })
    const damaged = (await readReceipt(first)).lines.find(line => line.bin === 'Hold A1').id
    await inspect(damaged, '0.25')
    await inspect(damaged, '0.75')
    await inspect((await readReceipt(january)).lines[0].id, '1')
    const returnedFromUsable = (await readReceipt(driveFirst)).lines[0].id
    await inspect(returnedFromUsable, '1', 'usable')
    const returned = (await readReceipt(first)).lines.find(line => line.id === damaged)
    assert.deepEqual([returned.quarantine, returned.returned, returned.events.length], ['0', '1', 2])

    const page = await h.raw(pageUrl, { cookie: reviewer })
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /Monthly vendor scorecard/)
    assert.match(html, /name="month" value="2026-02"/)
    assert.ok(html.includes(`href="${csvUrl}?month=2026-02"`))
    const scorecard = html.slice(html.indexOf('id="scorecard"'), html.indexOf('</section>', html.indexOf('id="scorecard"')))
    assert.doesNotMatch(scorecard, /DS-JAN/)
    assert.ok(scorecard.includes(`href="/app/purchase-orders/${bearingOrder.order}#receipt-line-${damaged}">Line 1 · Hold A1 · Damaged carton</a> · Quarantined, Returned`))
    assert.ok(scorecard.includes(`href="/app/purchase-orders/${driveOrder.order}#receipt-line-${returnedFromUsable}">Line 1 · B2</a> · Returned`))
    assert.match(scorecard, /No prior submission/)
    assert.doesNotMatch(scorecard, /Sound carton/)

    const download = async month => {
      const response = await h.raw(`${csvUrl}?month=${month}`, { cookie: stores })
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type'), /^text\/csv/)
      assert.match(response.headers.get('content-disposition'), /attachment/)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      const book = XLSX.read(new Uint8Array(await response.arrayBuffer()), { type: 'array', raw: true })
      const [columns, ...rows] = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, defval: '', raw: true })
      return rows.map(row => Object.fromEntries(columns.map((column, i) => [column, row[i]])))
    }
    const rows = await download('2026-02')
    const expected = []
    for (const { order } of [bearingOrder, driveOrder, unsentOrder]) {
      const purchase = await h.api(`purchase-orders/${order}`, reviewer)
      const { receipts } = await h.api(`purchase-orders/${order}/receipts`, stores)
      for (const receipt of receipts) {
        const receivedOn = siteDay(zone, receipt.created_at)
        if (!receivedOn.startsWith('2026-02-')) continue
        const revision = purchase.revisions.find(item => item.id === receipt.revision_id)
        const submittedOn = revision.send && revision.send.claimed_at <= receipt.created_at ? siteDay(zone, revision.send.claimed_at) : ''
        const promisedOn = receipt.snapshot.deliveryOn
        const quarantined = receipt.lines.filter(line => line.quarantine_milli > 0)
        const returned = receipt.lines.filter(line => line.events.some(event => event.kind === 'return'))
        const orderPath = `/app/purchase-orders/${order}`
        const orderUrl = `${orderPath}#purchase-revision-${revision.revision}`, receiptUrl = `${orderPath}#receipt-${receipt.id}`
        expected.push({
          Month: '2026-02', 'Vendor ID': receipt.supplier_id, Vendor: receipt.supplier_id === drives ? 'Drive Supply LLC' : 'Bearing Works, Inc.',
          PO: `PO-${purchase.number}`, 'PO revision': String(revision.revision), Receipt: receipt.external_id,
          'Received on': receivedOn, 'Promised on': promisedOn, 'Submitted on': submittedOn,
          'Lead days': submittedOn ? String(daysBetween(submittedOn, receivedOn)) : '',
          'Days late': String(Math.max(0, daysBetween(promisedOn, receivedOn))),
          'Quarantined lines': String(quarantined.length), 'Returned lines': String(returned.length),
          'Flagged lines': String(new Set([...quarantined, ...returned].map(line => line.id)).size),
          'Quarantined receipt line IDs': quarantined.map(line => line.id).join(' '),
          'Returned receipt line IDs': returned.map(line => line.id).join(' '),
          'Order URL': h.origin + orderUrl, 'Receipt URL': h.origin + receiptUrl, 'Vendor on PO': receipt.snapshot.supplier.name,
        })
        assert.ok(scorecard.includes(`href="${orderUrl}"`))
        assert.ok(scorecard.includes(`href="${receiptUrl}">${receipt.external_id}</a>`))
        const source = await h.raw(orderPath, { cookie: reviewer })
        assert.equal(source.status, 200)
        const sourceHtml = await source.text()
        assert.ok(sourceHtml.includes(`id="purchase-revision-${revision.revision}"`))
        assert.ok(sourceHtml.includes(`id="receipt-${receipt.id}"`))
        for (const line of new Set([...quarantined, ...returned])) assert.ok(sourceHtml.includes(`id="receipt-line-${line.id}"`))
      }
    }
    const byRef = (a, b) => a.Receipt.localeCompare(b.Receipt)
    assert.equal(rows.length, 5)
    assert.deepEqual(rows.sort(byRef), expected.sort(byRef))

    const summary = scorecard.match(/Monthly vendor totals<\/caption>.*?<tbody>(.*?)<\/tbody>/s)[1]
    const cells = [...summary.matchAll(/<tr>(.*?)<\/tr>/gs)].map(([, row]) =>
      [...row.matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map(([, cell]) => cell.replace(/<[^>]*>/g, '')))
    const sum = (records, column) => records.reduce((total, record) => total + Number(record[column]), 0)
    assert.deepEqual(cells, ['Bearing Works, Inc.', 'Drive Supply LLC'].map(vendor => {
      const deliveries = rows.filter(row => row.Vendor === vendor), timed = deliveries.filter(row => row['Lead days'] !== '')
      return [vendor, String(deliveries.length), String(deliveries.filter(row => Number(row['Days late']) > 0).length),
        `${(sum(timed, 'Lead days') / timed.length).toFixed(2)}${timed.length} of ${deliveries.length} timed`,
        ...['Quarantined lines', 'Returned lines', 'Flagged lines'].map(column => String(sum(deliveries, column)))]
    }))
    assert.deepEqual((await download('2026-01')).map(row =>
      [row.Receipt, row['Days late'], row['Quarantined lines'], row['Returned lines'], row['Flagged lines']]),
    [['DS-JAN', '0', '1', '1', '1']], 'later returns stay with the original receipt month')
    assert.deepEqual(await download('2025-12'), [])
    assert.match(await (await h.raw(`${pageUrl}?month=2025-12`, { cookie: stores })).text(), /No receipts recorded this month/)
    const planned = await h.api('site.create', owner, { name: 'Future warehouse', timezone: 'UTC' })
    for (const url of [pageUrl, csvUrl]) {
      assert.equal((await h.raw(`${url}?month=2026-13`, { cookie: owner })).status, 400)
      assert.equal((await h.raw(url)).status, 303)
      assert.equal((await h.raw(url, { cookie: owner, headers: { 'x-gasket-site': 'unknown' } })).status, 404)
      assert.equal((await h.raw(url, { cookie: owner, headers: { 'x-gasket-site': planned.id } })).status, 409)
    }
    assert.equal((await h.raw(csvUrl, { cookie: maintainer })).status, 403)
    assert.doesNotMatch(await (await h.raw(pageUrl, { cookie: maintainer })).text(), /Monthly vendor scorecard/)

    const otherCompany = await harness()
    try {
      const otherOwner = await otherCompany.owner()
      await otherCompany.api('site.configure', otherOwner, { name: 'Independent Machine Works', timezone: zone })
      for (const url of [pageUrl, csvUrl]) {
        assert.equal((await h.raw(url, { cookie: otherOwner })).status, 303)
        const response = await otherCompany.raw(`${url}?month=2026-02`, { cookie: otherOwner })
        assert.equal(response.status, 200)
        assert.doesNotMatch(await response.text(), /Bearing Works|Drive Supply|BW-FIRST|DS-LOCAL/)
      }
    } finally {
      await otherCompany.close()
    }
  } finally {
    await h.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await vendorScorecardJourney()
  console.log('BUY-008 monthly vendor scorecard and CSV passed')
}
