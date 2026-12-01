const normalize = value => value?.trim().toLowerCase().replace(/\s+/g, ' ') ?? ''
const dollars = cents => (cents / 100).toFixed(2)
const numberText = value => /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value) ? value.replaceAll(',', '') : ''
const numeric = value => numberText(value?.trim().replace(/^(?:USD\s*)?\$\s*|^USD\s+/i, ''))
const positive = value => /^\d{1,9}(?:\.\d{1,3})?$/.test(value) && Number(value) > 0
const validMoney = value => /^\d{1,9}(?:\.\d{1,2})?$/.test(numeric(value))
const maxLines = 50

function element(tag, text, attributes = {}) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
  return node
}

function button(text, action) {
  const control = element('button', text, { type: 'button', class: 'gk-secondary' })
  control.addEventListener('click', action)
  return control
}

function choice(options, first) {
  const select = element('select')
  select.append(new Option(first, ''))
  for (const [id, label] of options) select.append(new Option(label, id))
  return select
}

function preview(documentResult) {
  const canvas = element('canvas', '', { 'aria-label': 'Document preview with highlighted source', role: 'img' })
  const caption = element('p', '', { class: 'gk-hint', 'aria-live': 'polite' })
  const picker = choice(documentResult.pages.map((_, index) => [index, `Page ${index + 1}`]), 'Choose a page')
  picker.remove(0)
  picker.setAttribute('aria-label', 'Source page')
  function highlight(source) {
    const index = source?.page ?? Number(picker.value)
    picker.value = index
    const page = documentResult.pages[index]
    canvas.width = page.width
    canvas.height = page.height
    const context = canvas.getContext('2d')
    context.drawImage(page, 0, 0)
    if (source) {
      const { x0, y0, x1, y1 } = source.box
      context.fillStyle = '#ffcc3380'
      context.strokeStyle = '#8a4d00'
      context.lineWidth = 4
      context.fillRect(x0 - 4, y0 - 4, x1 - x0 + 8, y1 - y0 + 8)
      context.strokeRect(x0 - 4, y0 - 4, x1 - x0 + 8, y1 - y0 + 8)
      canvas.dataset.highlighted = 'yes'
      if (matchMedia('(max-width: 800px)').matches && panel.isConnected) canvas.scrollIntoView({ block: 'nearest' })
    } else delete canvas.dataset.highlighted
    caption.textContent = source ? `Page ${index + 1} · ${source.value ?? source.text} · OCR ${Math.round(source.confidence)}%` : `Page ${index + 1}`
  }
  picker.addEventListener('change', () => highlight())
  const panel = element('div', '', { class: 'gk-document-source' })
  if (documentResult.pages.length > 1) panel.append(picker)
  panel.append(canvas, caption)
  const text = element('details', '', { class: 'gk-details gk-document-transcript' })
  text.append(element('summary', 'Read recognized text'))
  text.append(...documentResult.rows.map(row => button(`Page ${row.page + 1} · ${row.text}`, () => highlight(row))))
  panel.append(text)
  highlight()
  return { panel, highlight }
}

function reviewField(parent, label, source, highlight, control, value = source?.value ?? '') {
  const field = element('div', '', { class: 'gk-field' })
  const caption = element('label', label)
  control ??= element('input')
  control.value = value
  caption.append(control)
  field.append(caption)
  if (source) {
    const confidence = Math.round(source.confidence)
    field.append(button(`Show ${label.toLowerCase()} source · ${confidence}%`, () => highlight(source)))
  } else {
    field.append(element('p', 'Check the document and enter the value.', { class: 'gk-hint' }))
  }
  parent.append(field)
  return control
}

function manageBillLines(form) {
  const container = form.querySelector('[data-bill-lines]')
  const template = form.querySelector('[data-bill-line-template]')
  const add = form.querySelector('[data-add-bill-line]')
  const update = () => {
    add.disabled = container.children.length >= maxLines
    for (const [index, row] of Array.from(container.children).entries()) {
      row.querySelector('legend').textContent = `Bill line ${index + 1}`
      row.querySelector('[data-remove-bill-line]').hidden = container.children.length <= 1
    }
  }
  const append = () => {
    const row = template.content.firstElementChild.cloneNode(true)
    container.append(row)
    update()
    return row
  }
  add.hidden = false
  add.addEventListener('click', () => append().querySelector('select').focus())
  container.addEventListener('click', event => {
    if (!event.target.matches('[data-remove-bill-line]')) return
    event.target.closest('[data-bill-line]').remove()
    update()
    add.focus()
  })
  return lines => {
    container.replaceChildren()
    for (const line of lines) {
      const row = append()
      for (const [name, value] of Object.entries(line)) row.querySelector(`[name="${name}"]`).value = value
    }
  }
}

function showReview(result, data, form, target, file, replaceBillLines) {
  const invoice = Boolean(replaceBillLines)
  const fields = element('div', '', { class: 'gk-document-fields' })
  const { panel, highlight } = preview(data)
  const layout = element('div', '', { class: 'gk-document-layout' })
  layout.append(fields, panel)
  result.replaceChildren(layout)
  result.hidden = false
  if (data.lines.length > maxLines) {
    fields.append(element('p', `Found ${data.lines.length} lines. Use a document with up to ${maxLines} lines or enter the draft manually. No lines were copied.`, { role: 'status' }))
    return
  }
  const supplierSource = data.header.vendor ?? data.rows.find(row =>
    target.suppliers.some(supplier => normalize(supplier.name) === normalize(row.text)))
  const supplierText = supplierSource?.value ?? supplierSource?.text
  const supplierMatches = target.suppliers.filter(supplier => normalize(supplier.name) === normalize(supplierText))
  const supplier = reviewField(fields, 'Supplier match', supplierSource, highlight,
    choice(target.suppliers.map(supplier => [supplier.id, supplier.name]), 'Choose supplier'),
    supplierMatches.length === 1 ? supplierMatches[0].id : '')
  const supplierHint = element('p', '', { class: 'gk-hint' })
  fields.append(supplierHint)
  const reference = reviewField(fields, invoice ? 'Review invoice reference' : 'Review delivery reference', data.header.reference, highlight)
  const tax = reviewField(fields, 'Review sales tax (USD)', data.header.salesTax, highlight, null, numeric(data.header.salesTax?.value))
  if (target.expectedTax !== undefined && data.header.salesTax &&
      Math.round(Number(numeric(data.header.salesTax.value)) * 100) !== target.expectedTax) {
    fields.append(element('p', `Tax differs from the PO's $${dollars(target.expectedTax)}. Check the source and enter the applicable tax.`, { class: 'gk-hint' }))
  }
  const freight = reviewField(fields, 'Review freight (USD)', data.header.freight, highlight, null, numeric(data.header.freight?.value))
  const reviewLines = element('div')
  const sections = []
  const confirmed = element('input', '', { type: 'checkbox' })
  const add = button('Add review line', () => { confirmed.checked = false; appendLine({}).controls.sku.focus() })
  const update = () => {
    supplierHint.textContent = target.targetSupplier && supplier.value && supplier.value !== target.targetSupplier
      ? 'The selected supplier differs from the linked PO revision. Resolve the supplier before copying.'
      : supplierMatches.length === 1 ? 'Exact supplier name found. Confirm the selection.'
      : 'Supplier name is uncertain. Choose the supplier from this company.'
    add.disabled = sections.length >= maxLines
    for (const [index, line] of sections.entries()) line.section.querySelector('legend').textContent = `Review line ${index + 1}`
  }

  function appendLine(source) {
    const section = element('fieldset')
    section.append(element('legend', 'Review line'))
    const controls = {}
    const sku = controls.sku = reviewField(section, 'Vendor SKU', source.sku, highlight)
    const possibleLines = (target.lines ?? []).map((line, index) => ({ ...line, index })).filter(line => line.kind === 'part')
    if (!invoice) {
      controls.orderLine = reviewField(section, 'Purchase order line', null, highlight,
        choice(possibleLines.map(line => [line.index, `${line.index + 1} · ${line.description} (${line.outstanding} ${line.unit} outstanding)`]), 'Choose PO line'),
        possibleLines.length === 1 ? String(possibleLines[0].index) : '')
    }
    const part = controls.part = reviewField(section, 'Stock part match', source.sku, highlight,
      choice(target.parts.map(item => [item.id, `${item.number} · ${item.name} (${item.unit})`]), 'Choose stock part'), '')
    const hint = element('p', '', { class: 'gk-hint' })
    section.append(hint)
    controls.quantity = reviewField(section, 'Review quantity', source.quantity, highlight, null, numberText(source.quantity?.value))
    controls.unit = reviewField(section, 'Review unit', source.unit, highlight)
    const pack = reviewField(section, 'Source pack size', source.pack, highlight, null, numberText(source.pack?.value))
    if (invoice || source.price) {
      const price = controls.unitPrice = reviewField(section, invoice ? 'Review USD per unit' : 'Source USD per unit',
        source.price, highlight, null, numeric(source.price?.value))
      price.readOnly = !invoice
    }
    const discrepancy = element('p', '', { class: 'gk-hint' })
    section.append(discrepancy)
    const entry = { section, controls, updateMatch }
    section.append(button('Remove review line', () => {
      confirmed.checked = false
      sections.splice(sections.indexOf(entry), 1)
      section.remove()
      update()
      add.focus()
    }))
    reviewLines.append(section)
    sections.push(entry)

    function updateMatch(propose = false) {
      const catalog = target.catalog.filter(item => item.supplier_id === supplier.value && normalize(item.sku) === normalize(sku.value))
      const matches = catalog.length ? target.parts.filter(item => catalog.some(record => record.part_id === item.id))
        : target.parts.filter(item => normalize(item.number) === normalize(sku.value))
      if (propose) part.value = matches.length === 1 ? matches[0].id : ''
      hint.textContent = matches.length === 1 && part.value === matches[0].id ? 'Exact SKU match found. Confirm the stock part.'
        : 'Part match is uncertain. Choose a stock part from this company.'
      const selected = target.parts.find(item => item.id === part.value)
      const item = catalog.find(item => item.part_id === part.value)
      const orderLine = possibleLines.find(line => String(line.index) === controls.orderLine?.value)
      const stockUnit = orderLine?.unit ?? selected?.unit
      const sourceUnit = normalize(source.unit?.value)
      const unitDiffers = stockUnit && sourceUnit && sourceUnit !== normalize(stockUnit)
      const notes = []
      if (unitDiffers) notes.push(`Document unit differs from the stock unit (${stockUnit}). Check the pack and quantity.`)
      if (item?.pack_milli && pack.value && Number(pack.value) !== item.pack_milli / 1000) {
        notes.push(`Pack size differs from the supplier catalog (${item.pack_milli / 1000}). Confirm the correct quantity and unit.`)
      }
      if (item?.price_cents != null && source.price && Math.round(Number(numeric(source.price.value)) * 100) !== item.price_cents) {
        notes.push(`Document price differs from the supplier catalog ($${dollars(item.price_cents)} per ${item.unit}).`)
      }
      if (orderLine && source.price && sourceUnit === normalize(orderLine.unit) && Math.round(Number(numeric(source.price.value)) * 100) !== orderLine.unitPriceCents) {
        notes.push(`Document price differs from the purchase order ($${dollars(orderLine.unitPriceCents)} per ${orderLine.unit}).`)
      }
      if (unitDiffers) {
        const sourcePack = Number(pack.value) || (item && normalize(item.unit) === sourceUnit ? item.pack_milli / 1000 : 0)
        const converted = Number(numberText(source.quantity?.value)) * sourcePack
        if (converted > 0) notes.push(`The source pack suggests ${Number(converted.toFixed(3))} ${stockUnit}.`)
        if (!invoice && normalize(controls.unit.value) === sourceUnit && controls.quantity.value === numberText(source.quantity?.value)) controls.quantity.value = ''
      }
      discrepancy.textContent = notes.join(' ')
    }

    part.addEventListener('change', () => updateMatch())
    sku.addEventListener('change', () => updateMatch(true))
    controls.unit.addEventListener('change', () => updateMatch())
    controls.orderLine?.addEventListener('change', () => updateMatch())
    pack.addEventListener('change', () => updateMatch())
    updateMatch(true)
    update()
    return entry
  }

  supplier.addEventListener('change', () => {
    for (const line of sections) line.updateMatch(true)
    update()
  })
  for (const line of data.lines.length ? data.lines : [{}]) appendLine(line)
  const check = element('label', '', { class: 'gk-check' })
  check.append(confirmed, ' I reviewed the source, matches, quantities and charges.')
  const status = element('p', '', { role: 'status' })
  fields.addEventListener('input', event => {
    if (event.target !== confirmed) confirmed.checked = false
  })
  const copy = button(invoice ? 'Copy into bill draft' : 'Copy into receiving draft', () => {
    if (!confirmed.checked) { status.textContent = 'Confirm your review before copying.'; confirmed.focus(); return }
    if (!supplier.value || target.targetSupplier && target.targetSupplier !== supplier.value) {
      status.textContent = 'Choose the supplier for this draft.'; supplier.focus(); return
    }
    if (!reference.value.trim() || reference.value.trim().length > 200) {
      status.textContent = 'Enter a document reference of up to 200 characters.'; reference.focus(); return
    }
    if (!validMoney(tax.value) || !validMoney(freight.value)) {
      status.textContent = 'Enter sales tax and freight. Enter 0.00 when a charge does not apply.'; return
    }
    const lines = sections.map(({ controls }) => Object.fromEntries(Object.entries(controls).map(([key, input]) => [key, input.value.trim()])))
    if (!lines.length || lines.some(line => !line.part || !positive(numberText(line.quantity)) || !line.unit ||
      (invoice ? !validMoney(line.unitPrice) : line.orderLine === ''))) {
      status.textContent = 'Complete the part, quantity and unit on each reviewed line.'; return
    }
    if (invoice) {
      if (lines.some(line => line.sku.length > 160 || line.unit.length > 20)) {
        status.textContent = 'Keep each vendor SKU within 160 characters and each unit within 20 characters.'; return
      }
      form.elements.supplier.value = supplier.value
      replaceBillLines(lines.map(line => ({ part: line.part, vendorSku: line.sku, quantity: numberText(line.quantity), unit: line.unit, unitPrice: numeric(line.unitPrice) })))
    } else {
      const distinct = new Set(lines.map(line => line.orderLine))
      if (distinct.size !== lines.length || lines.some(line => !target.parts.some(part => part.id === line.part &&
        part.unit === target.lines[Number(line.orderLine)]?.unit && normalize(part.unit) === normalize(line.unit)))) {
        status.textContent = 'Use one reviewed line per PO line and enter the quantity in the PO stock unit.'; return
      }
      if (lines.some(line => Number(numberText(line.quantity)) > Number(target.lines[Number(line.orderLine)].outstanding))) {
        status.textContent = 'A reviewed quantity exceeds the outstanding quantity on its PO line.'; return
      }
      const rows = form.querySelectorAll('[data-receipt-line]')
      // Bin, lot and inspection values describe the previous delivery.
      for (const row of rows) {
        row.querySelector('select').value = ''
        for (const input of row.querySelectorAll('input:not([type="hidden"])')) input.value = input.name === 'quarantine' ? '0' : ''
      }
      form.elements.note.value = ''
      form.elements.backorderNote.value = ''
      for (const line of lines) {
        const row = rows[Number(line.orderLine)]
        row.querySelector('[name="part"]').value = line.part
        row.querySelector('[name="quantity"]').value = numberText(line.quantity)
      }
    }
    const referenceField = form.elements[invoice ? 'reference' : 'externalId']
    referenceField.value = reference.value.trim()
    form.elements.salesTax.value = numeric(tax.value)
    form.elements.freight.value = numeric(freight.value)
    const attach = file.size <= 1_500_000
    const attachment = form.elements[invoice ? 'invoiceSource' : 'packingSlip']
    attachment.value = ''
    form.elements.namedItem('__gk_files')?.remove()
    form.querySelector('[data-kept-attachment]')?.remove()
    if (attach) {
      const transfer = new DataTransfer()
      transfer.items.add(file)
      attachment.files = transfer.files
    }
    status.textContent = `Values copied. ${attach ? 'The original is attached to the draft.' : 'The original exceeds the 1.5 MB attachment limit.'}`
    form.querySelector('[data-document-copy-status]')?.remove()
    const feedback = element('p', status.textContent, { 'data-document-copy-status': '', class: 'gk-flash', role: 'status' })
    form.prepend(feedback)
    referenceField.focus()
  })
  fields.append(reviewLines, add, check, element('p', invoice
    ? 'Copying replaces the current bill lines and attachment.'
    : 'Copying replaces the current delivery lines, inspection details and attachment. Stock changes when you record the delivery.', { class: 'gk-hint' }), copy, status)
  const firstSource = supplierSource ?? data.header.reference ?? data.lines[0]?.sku
  if (firstSource) highlight(firstSource)
}

for (const workspace of document.querySelectorAll('[data-document-workspace]')) {
  const review = workspace.querySelector('[data-document-review]')
  const form = workspace.querySelector('[data-document-draft] form')
  const target = JSON.parse(review.querySelector('template').content.textContent)
  const replaceBillLines = form.querySelector('[data-bill-lines]') ? manageBillLines(form) : null
  const input = review.querySelector('[name="reviewSource"]')
  const result = review.querySelector('[data-review-result]')
  const status = review.querySelector('[data-review-status]')
  review.hidden = false
  input.addEventListener('change', async () => {
    result.replaceChildren()
    result.hidden = true
    const file = input.files[0]
    if (!file) { status.textContent = ''; return }
    input.disabled = true
    try {
      status.textContent = 'Preparing local document reader…'
      const { readDocument } = await import('/document-reader.js')
      const data = await readDocument(file, message => { status.textContent = message })
      status.textContent = data.rows.length ? 'Document ready to review.' : 'No text could be read. Use the preview to enter the fields.'
      showReview(result, data, form, target, file, replaceBillLines)
    } catch (error) {
      console.warn('Local document reading failed', error)
      status.textContent = 'Could not read this document. Choose a clear PNG, JPEG or PDF up to five pages and 12 MB, or enter the draft manually.'
      input.value = ''
    } finally {
      input.disabled = false
    }
  })
}
