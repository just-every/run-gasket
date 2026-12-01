import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { file, harness } from './harness.mjs'
import { installation } from './installation.mjs'
import { extract } from '../../public/document-reader.js'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')

function checkExtractionBounds() {
  const row = text => ({
    page: 0, text,
    words: text.split(' ').map((value, index) => ({ text: value, confidence: 90, box: { x0: index * 100, y0: 0, x1: index * 100 + 50, y1: 20 } })),
  })
  const many = extract(Array.from({ length: 51 }, (_, index) => row(`SKU: DOC-${index} Qty: 1,024.25`)))
  assert.equal(many.lines.length, 51, 'the UI can report overflow without dropping the last line')
  assert.equal(many.lines.at(-1).quantity.value, '1,024.25', 'decimal and grouping marks stay with the source quantity')
  const uncertain = extract([row('SKU: DOC-1 Qty: 1.2345 Price: $2.345'), row('SKU: DOC-2'), row('Qty: 4')])
  assert.equal(uncertain.lines.length, 2, 'partial lines remain available to review')
  assert.equal(uncertain.lines[0].quantity, null, 'excess precision must not be truncated into a proposal')
  assert.equal(uncertain.lines[0].price, null)
  assert.equal(uncertain.lines[1].quantity.value, '4')
}

async function skewedDocument(page, heading, rows) {
  const encoded = await page.evaluate(({ heading, rows }) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 700
    const context = canvas.getContext('2d')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.translate(80, 30)
    context.rotate(4 * Math.PI / 180)
    context.fillStyle = '#182029'
    context.font = 'bold 55px Arial'
    context.fillText(heading, 0, 65)
    context.font = '42px Arial'
    for (const [index, text] of rows.entries()) context.fillText(text, 0, 160 + 74 * index)
    return canvas.toDataURL().split(',')[1]
  }, { heading, rows })
  return Buffer.from(encoded, 'base64')
}

function signIn(context, origin, cookie) {
  return context.addCookies(cookie.split('; ').map(pair => {
    const equals = pair.indexOf('=')
    return { name: pair.slice(0, equals), value: pair.slice(equals + 1), url: origin }
  }))
}

export async function purchasingDocumentsJourney(h, cookie) {
  checkExtractionBounds()
  const supplierFacts = { contact: 'Faye Buyer', phone: '+1 216 555 0182', street: '4100 Lakeside Avenue', city: 'Cleveland',
    state: 'OH', zip: '44114', taxTreatment: 'sales_tax', paymentTerms: 'Net 30', leadDays: 6, active: true }
  const supplier = (await h.api('supplier.save', cookie.owner, { ...supplierFacts, name: 'Meridian Industrial Parts', email: 'sales@meridian.example.test' })).id
  const other = (await h.api('supplier.save', cookie.owner, { ...supplierFacts, name: 'Harbor Industrial Parts', email: 'sales@harbor.example.test' })).id
  const center = (await h.api('costcenter.save', cookie.owner, { code: 'AGENT-008', name: 'Pump service', active: true })).id
  const csv = 'number,name,unit,manufacturer,manufacturerNumber,vendorNumber,packUnit,packQuantity,price\nDOC-7420,Drive seal,each,Arc,ARC7420,MS7420,box,6,48.00\n'
  const catalog = { supplier, file: file('seals.csv', csv, 'text/csv') }
  const { fingerprint } = await h.api('catalog.preview', cookie.owner, catalog)
  await h.api('catalog.import', cookie.owner, { ...catalog, fingerprint })
  const part = (await h.api('parts/lookup?number=DOC-7420', cookie.lead)).id
  const { today } = await h.api('me', cookie.owner)
  const { id: order } = await h.api('purchase.save', cookie.owner, {
    supplier, costCenter: center, deliveryOn: today, taxTreatment: 'sales_tax', salesTax: '2.00',
    kind: ['part', 'part'], description: ['Drive seal', 'Spare drive seal'], quantity: ['20', '5'], unit: ['each', 'each'],
    unitPrice: ['8.00', '8.00'], reason: 'Replace leaking drive seals',
  })
  await h.api('purchase.approve', cookie.sam, { order, revision: 1 })
  const orderPath = `/app/purchase-orders/${order}`
  const getStock = async () => (await h.api(`parts/${part}`, cookie.lead)).onHand
  const receipts = () => h.api(`purchase-orders/${order}/receipts`, cookie.lead)
  assert.equal(await getStock(), '0')
  assert.equal((await h.raw('/app/supplier-bills')).status, 303)
  assert.equal((await h.raw('/app/supplier-bills', { cookie: cookie.lead })).status, 403)
  assert.equal((await h.raw('/app/supplier-bills?revision=missing', { cookie: cookie.owner })).status, 404)
  await h.api('bill.draft', undefined, {}, 401)
  await h.api('bill.draft', cookie.lead, {}, 403)
  assert.equal((await h.raw('/app/do/bill.draft', { form: new URLSearchParams() })).status, 401)

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--ignore-certificate-errors', '--use-mock-keychain', '--password-store=basic'] })
  try {
    const stores = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } })
    const buyer = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 900 } })
    await signIn(stores, h.origin, cookie.lead)
    await signIn(buyer, h.origin, cookie.owner)
    const receiving = await stores.newPage(), bills = await buyer.newPage()
    const outbound = [], writes = []
    for (const page of [receiving, bills]) {
      page.on('console', message => {
        if (message.text().startsWith('Local document reading failed')) console.error(message.text())
      })
    }
    for (const context of [stores, buyer]) {
      await context.route('**/*', route => {
        const request = route.request(), url = new URL(request.url())
        if (url.origin === h.origin) {
          if (request.method() === 'POST') writes.push(url.pathname)
          return route.continue()
        }
        outbound.push(request.url())
        return route.abort()
      })
    }

    const slip = await skewedDocument(receiving, 'PACKING SLIP', [
      'Supplier: MERIDIAN PARTS SALES',
      'Packing slip: DEL2048',
      'SKU: NEW7420  Qty: 2  Unit: box  Pack size: 4',
      'Sales tax: $4.50',
      'Freight: $1.00',
    ])
    await receiving.goto(h.origin + orderPath)
    const receiptForm = receiving.locator('form[action="/app/do/receipt.receive"]')
    const firstReceiptLine = receiptForm.locator('[data-receipt-line]').first()
    const priorReceiptLine = receiptForm.locator('[data-receipt-line]').last()
    await priorReceiptLine.getByLabel('Stock part').selectOption(part)
    await priorReceiptLine.getByLabel('Delivered quantity').fill('3')
    await firstReceiptLine.getByLabel('Lot').fill('PRIOR-LOT')
    const packingSlipPicker = receiving.getByLabel('Choose packing slip')
    await expect(packingSlipPicker).toBeVisible()
    await packingSlipPicker.setInputFiles({ name: 'delivery.png', mimeType: 'image/png', buffer: slip })
    await expect(receiving.getByText('Document ready to review.')).toBeVisible({ timeout: 45_000 })
    const slipReview = receiving.locator('[data-document-review]')
    await expect(slipReview.getByText(/supplier name is uncertain/i)).toBeVisible()
    await expect(slipReview.getByText(/part match is uncertain/i)).toBeVisible()
    await expect(slipReview.getByText(/tax differs from the PO's \$2.00/i)).toBeVisible()
    await slipReview.getByRole('button', { name: /show source pack size source/i }).click()
    await expect(slipReview.locator('canvas[data-highlighted]')).toBeVisible()
    await expect(slipReview.getByText(/Page 1 · 4 · OCR \d+%/)).toBeVisible()
    await slipReview.getByLabel('Supplier match').selectOption(other)
    await expect(slipReview.getByText(/supplier differs from the linked PO/i)).toBeVisible()
    await slipReview.getByLabel('Supplier match').selectOption(supplier)
    await slipReview.getByLabel('Stock part match').selectOption(part)
    await slipReview.getByLabel('Purchase order line').selectOption('0')
    await expect(slipReview.getByText(/source pack suggests 8 each/i)).toBeVisible()
    await slipReview.getByLabel('Review quantity').fill('21')
    await slipReview.getByLabel('Review unit').fill('each')
    await slipReview.getByLabel('Review sales tax (USD)').fill('2.00')
    await slipReview.getByRole('button', { name: 'Copy into receiving draft' }).click()
    await expect(slipReview.getByText('Confirm your review before copying.')).toBeVisible()
    await slipReview.getByLabel(/I reviewed the source/).check()
    await slipReview.getByRole('button', { name: 'Copy into receiving draft' }).click()
    await expect(slipReview.getByText(/quantity exceeds the outstanding quantity/i)).toBeVisible()
    await expect(priorReceiptLine.getByLabel('Delivered quantity')).toHaveValue('3')
    await slipReview.getByLabel('Review quantity').fill('8')
    await slipReview.getByLabel(/I reviewed the source/).check()
    await slipReview.getByRole('button', { name: 'Copy into receiving draft' }).click()
    await expect(receiptForm.getByLabel('Delivery receipt identity')).toHaveValue('DEL2048')
    await expect(firstReceiptLine.getByLabel('Stock part')).toHaveValue(part)
    await expect(firstReceiptLine.getByLabel('Delivered quantity')).toHaveValue('8')
    await expect(firstReceiptLine.getByLabel('Lot')).toHaveValue('')
    await expect(priorReceiptLine.getByLabel('Stock part')).toHaveValue('')
    await expect(priorReceiptLine.getByLabel('Delivered quantity')).toHaveValue('')
    await expect(receiptForm.getByLabel('Delivery sales tax (USD)')).toHaveValue('2.00')
    assert.equal(await getStock(), '0')
    assert.equal((await receipts()).receipts.length, 0)

    const invoiceImage = await skewedDocument(bills, 'INVOICE', [
      'Vendor: MERIDIAN PARTS SALES',
      'Invoice: INV2049',
      'SKU: MS7420  Qty: 2  Unit: box  Pack size: 4',
      'Unit price: $24.00',
      'Sales tax: $4.50',
      'Freight: $1.00',
    ])
    const pdf = await PDFDocument.create()
    const invoicePage = pdf.addPage([800, 350])
    invoicePage.drawImage(await pdf.embedPng(invoiceImage), { x: 0, y: 0, width: 800, height: 350 })
    const invoice = Buffer.from(await pdf.save())
    await bills.goto(h.origin + orderPath)
    await bills.getByRole('link', { name: 'Draft supplier bill for this revision' }).click()
    const invoicePicker = bills.getByLabel('Choose invoice')
    await expect(invoicePicker).toBeVisible()
    await invoicePicker.setInputFiles({ name: 'invoice.pdf', mimeType: 'application/pdf', buffer: invoice })
    await expect(bills.getByText('Document ready to review.')).toBeVisible({ timeout: 45_000 })
    const invoiceReview = bills.locator('[data-document-review]')
    await invoiceReview.getByRole('button', { name: /show review sales tax.*source/i }).click()
    await expect(invoiceReview.getByText(/Page 1 · 4.50 · OCR/)).toBeVisible()
    await invoiceReview.getByLabel('Supplier match').selectOption(supplier)
    await expect(invoiceReview.getByLabel('Stock part match')).toHaveValue(part)
    await expect(invoiceReview.getByText(/pack size differs from the supplier catalog \(6\)/i)).toBeVisible()
    await expect(invoiceReview.getByText(/document price differs from the supplier catalog/i)).toBeVisible()
    await expect(invoiceReview.getByLabel('Review USD per unit')).toHaveValue('24.00')
    assert.equal(await bills.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'review fits on a phone')
    await invoiceReview.getByLabel('Review quantity').fill('8')
    await invoiceReview.getByLabel('Review unit').fill('each')
    await invoiceReview.getByLabel('Review USD per unit').fill('6.00')
    await invoiceReview.getByLabel('Review sales tax (USD)').fill('2.25')
    await invoiceReview.getByLabel(/I reviewed the source/).check()
    await invoiceReview.getByRole('button', { name: 'Copy into bill draft' }).click()
    const billForm = bills.locator('form[action="/app/do/bill.draft"]')
    await expect(billForm.getByLabel('Supplier')).toHaveValue(supplier)
    await expect(billForm.getByLabel('Stock part')).toHaveValue(part)
    await expect(billForm.getByLabel('Quantity')).toHaveValue('8')
    await expect(billForm.getByLabel('Sales tax (USD)')).toHaveValue('2.25')
    assert.deepEqual(writes, [], 'reading, reviewing and copying either document makes no browser writes')
    await Promise.all([bills.waitForURL(/supplier-bills\/[\w-]+\?notice=/), billForm.getByRole('button', { name: 'Save bill draft' }).click()])
    await expect(bills.getByRole('heading', { name: 'Bill draft INV2049' })).toBeVisible()
    const savedLine = bills.getByRole('table', { name: 'Reviewed bill lines' }).locator('tbody td .gk-cell')
    await expect(savedLine).toHaveText(['DOC-7420 · Drive seal', 'MS7420', '8', 'each', '$6.00'])
    await expect(bills.getByText('$2.25', { exact: true })).toBeVisible()
    const draft = new URL(bills.url()).pathname
    const download = await bills.getByRole('link', { name: 'Download invoice.pdf' }).getAttribute('href')
    for (const path of [draft, download]) {
      assert.equal((await h.raw(path, { cookie: cookie.lead })).status, 403)
      assert.equal((await h.raw(path, { cookie: cookie.owner, headers: { 'x-gasket-site': 'another-installation' } })).status, 404)
    }
    const original = await h.raw(download, { cookie: cookie.owner })
    assert.equal(digest(Buffer.from(await original.arrayBuffer())), digest(invoice))
    assert.equal(await getStock(), '0', 'saving an invoice draft does not receive stock')
    assert.equal((await receipts()).receipts.length, 0)

    await Promise.all([receiving.waitForURL(url => url.searchParams.has('notice')), receiptForm.getByRole('button', { name: 'Record delivery' }).click()])
    assert.equal(await getStock(), '8', 'only the signed-in stores action receives stock')
    const received = (await receipts()).receipts[0]
    assert.equal(received.external_id, 'DEL2048')
    assert.equal(received.lines.length, 1)
    assert.equal(received.sales_tax_cents, 200)
    assert.equal(received.evidence[0].sha256, digest(slip))
    assert.deepEqual(writes, ['/app/do/bill.draft', '/app/do/receipt.receive'])
    assert.deepEqual(outbound, [], 'browser document reading makes no third-party requests')
    return { draft, download, invoice }
  } finally { await browser.close() }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const h = await harness()
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Meridian Pump Works', timezone: 'America/New_York' })
    await h.api('access.give', owner, { name: 'Lynn Stores', email: 'stores@example.test', role: 'lead' })
    await h.api('access.give', owner, { name: 'Sam Supervisor', email: 'review@example.test', role: 'supervisor' })
    const { draft, download, invoice } = await purchasingDocumentsJourney(h, {
      owner, lead: await h.signIn('stores@example.test'), sam: await h.signIn('review@example.test'),
    })
    const saved = await h.raw(draft, { cookie: owner })
    assert.equal(saved.status, 200)
    const invoiceDetails = html => html.match(/<h1>Bill draft[\s\S]*?<\/main>/)?.[0].replace(/f-card-\d+/g, 'f-card')
    const expected = invoiceDetails(await saved.text())
    assert.ok(expected?.includes(digest(invoice)))
    await h.stop()
    const archive = join(h.installation.root, 'exports', 'purchasing-documents.rer')
    await h.installation.rer('export', '--output', archive)
    const target = await installation()
    try {
      await target.rer('import', '--input', archive, '--yes')
      const restored = await harness({ vars: h.vars, installation: target })
      try {
        assert.equal((await restored.raw(download, { cookie: owner })).status, 303, 'source sessions do not transfer to the restored installation')
        const signed = await restored.signIn(h.vars.OWNER_EMAIL)
        assert.equal((await restored.raw('/setup', { cookie: signed, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
        const restoredBill = await restored.raw(draft, { cookie: signed })
        assert.equal(restoredBill.status, 200)
        assert.equal(invoiceDetails(await restoredBill.text()), expected, 'restored reviewed fields and source digest reconcile')
        const restoredSource = await restored.raw(download, { cookie: signed })
        assert.equal(restoredSource.status, 200)
        assert.deepEqual(Buffer.from(await restoredSource.arrayBuffer()), invoice, 'restored original invoice bytes reconcile')
      } finally { await restored.close() }
    } finally { await target.remove() }
    console.log('AGENT-008 purchasing document browser journey passed')
  } finally { await h.close() }
}
