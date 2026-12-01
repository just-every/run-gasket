const assets = '/document-reader'
const maxPages = 5
const maxDimension = 2400

function canvas(width, height) {
  const surface = document.createElement('canvas')
  surface.width = Math.ceil(width)
  surface.height = Math.ceil(height)
  return surface
}

async function photo(file) {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height))
    const surface = canvas(bitmap.width * scale, bitmap.height * scale)
    const context = surface.getContext('2d', { alpha: false })
    context.fillStyle = '#fff'
    context.fillRect(0, 0, surface.width, surface.height)
    context.drawImage(bitmap, 0, 0, surface.width, surface.height)
    return [surface]
  } finally { bitmap.close() }
}

async function pdf(file) {
  const { getDocument, GlobalWorkerOptions } = await import(assets + '/pdf.mjs')
  GlobalWorkerOptions.workerSrc = assets + '/pdf-worker.mjs'
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    isEvalSupported: false, enableXfa: false, useWasm: false, disableFontFace: true, useSystemFonts: true,
    maxImageSize: 25_000_000,
  })
  try {
    const document = await task.promise
    if (document.numPages > maxPages) throw new Error('Choose a PDF with up to five pages.')
    const pages = []
    for (let index = 1; index <= document.numPages; index++) {
      const page = await document.getPage(index)
      const size = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: maxDimension / Math.max(size.width, size.height) })
      const surface = canvas(viewport.width, viewport.height)
      await page.render({ canvasContext: surface.getContext('2d'), viewport }).promise
      pages.push(surface)
    }
    return pages
  } finally { await task.destroy() }
}

async function recognize(pages, progress) {
  const { default: { createWorker } } = await import(assets + '/ocr.js')
  let worker
  let timer, stopped = false, rejectWorker
  const failed = new Promise((_, reject) => { rejectWorker = reject })
  try {
    const recognition = async () => {
      worker = await createWorker('eng', 1, {
        workerPath: assets + '/ocr-worker.js',
        corePath: assets + '/ocr-core.wasm.js',
        langPath: location.origin + assets,
        workerBlobURL: false,
        errorHandler: error => rejectWorker(new Error(String(error))),
      })
      if (stopped) { await worker.terminate(); return [] }
      await worker.setParameters({ tessedit_pageseg_mode: '3' })
      const rows = []
      for (const [page, surface] of pages.entries()) {
        progress(`Reading page ${page + 1} of ${pages.length}…`)
        const { data } = await worker.recognize(surface, {}, { blocks: true, text: false })
        rows.push(...(data.blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines))
          .filter(line => line.words.length)
          .sort((left, right) => left.bbox.y0 - right.bbox.y0 || left.bbox.x0 - right.bbox.x0)
          .map(line => ({ page, box: line.bbox, confidence: line.confidence,
            words: line.words.map(word => ({ text: word.text, box: word.bbox, confidence: word.confidence })),
            text: line.words.map(word => word.text).join(' ') })))
      }
      return rows
    }
    return await Promise.race([recognition(), failed, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Reading timed out. Try a smaller or clearer document.')), 60_000)
    })])
  } finally {
    stopped = true
    clearTimeout(timer)
    await worker?.terminate()
  }
}

export async function readDocument(file, progress) {
  if (!/\.(pdf|png|jpe?g)$/i.test(file.name) || file.size > 12_000_000) {
    throw new Error('Choose a PNG, JPEG or PDF up to 12 MB.')
  }
  const pages = await (/\.pdf$/i.test(file.name) ? pdf(file) : photo(file))
  const rows = await recognize(pages, progress)
  return { pages, rows, ...extract(rows) }
}

const wholeNumber = '(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)'
const money = `(?:USD\\s*)?\\$?\\s*(${wholeNumber}(?:\\.[0-9]{1,2})?)`
const quantity = `${wholeNumber}(?:\\.[0-9]{1,3})?`
const number = `(${quantity})(?=\\s|$)`

function source(row, value, start) {
  let offset = 0
  const matched = row.words.filter(word => {
    const left = offset
    offset += word.text.length + 1
    return start < offset - 1 && start + value.length > left
  })
  if (!matched.length) return { value, ...row }
  return { value, page: row.page, confidence: Math.min(...matched.map(word => word.confidence)),
    box: { x0: Math.min(...matched.map(word => word.box.x0)), y0: Math.min(...matched.map(word => word.box.y0)),
      x1: Math.max(...matched.map(word => word.box.x1)), y1: Math.max(...matched.map(word => word.box.y1)) } }
}

function readField(row, pattern) {
  const match = pattern.exec(row.text)
  return match ? source(row, match[1], match.indices[1][0]) : null
}

const fields = {
  vendor: /^(?:supplier|vendor|sold by|from)\s*[:#-]?\s+(.+)$/id,
  reference: /^(?:(?:invoice|packing\s+slip|delivery(?:\s+note)?|receipt)(?:\s*(?:no\.?|number|ref(?:erence)?))?\s*[:#-]?\s+)([\w/-]*\d[\w/-]*)\s*$/id,
  salesTax: new RegExp(`^(?:sales\\s+tax|tax(?:\\s+total)?)\\s*[:=]?\\s+${money}\\s*$`, 'id'),
  freight: new RegExp(`^(?:freight|shipping|delivery charge)\\s*[:=]?\\s+${money}\\s*$`, 'id'),
}

const lineFields = {
  sku: /(?:^|\s)(?:sku|part(?:\s+(?:no\.?|number))?|item)\s*[:#]?\s+([\w./-]+)/id,
  quantity: new RegExp(`(?:^|\\s)(?:qty|quantity)\\s*[:=]?\\s+${number}`, 'id'),
  unit: /(?:^|\s)(?:unit(?!\s+price)|uom)\s*[:=]?\s+([a-z][a-z/-]{0,19})\b/id,
  pack: new RegExp(`(?:^|\\s)(?:pack(?:\\s+size)?|units\\s+per\\s+pack)\\s*[:=]?\\s+${number}`, 'id'),
  price: new RegExp(`(?:^|\\s)(?:unit\\s+price|price(?:\\s+each)?)\\s*[:=]?\\s+${money}(?=\\s|$)`, 'id'),
}

const tableHeadings = new Map([
  ['sku', 'sku'], ['item', 'sku'], ['part', 'sku'], ['qty', 'quantity'], ['quantity', 'quantity'], ['unit', 'unit'], ['uom', 'unit'],
  ['pack', 'pack'], ['size', 'pack'], ['price', 'price'], ['rate', 'price'],
  ['description', 'ignore'], ['amount', 'ignore'], ['total', 'ignore'], ['extended', 'ignore'],
])

function columnsFor(row) {
  const columns = row.words.map(word => ({ key: tableHeadings.get(word.text.toLowerCase()), x: word.box.x0 })).filter(word => word.key)
  return columns.some(column => column.key === 'sku') && columns.some(column => column.key === 'quantity') ? columns : null
}

function tableLine(row, columns) {
  const line = {}
  let offset = 0
  for (const word of row.words) {
    const x = word.box.x0
    const column = columns.findLast(column => x >= column.x - 12)
    if (column && column.key !== 'ignore' && !line[column.key]) line[column.key] = source(row, word.text, offset)
    offset += word.text.length + 1
  }
  return line.sku && /^[\w./-]+$/.test(line.sku.value) && line.quantity ? line : null
}

export function extract(rows) {
  const header = Object.fromEntries(Object.entries(fields).map(([key, pattern]) =>
    [key, rows.map(row => readField(row, pattern)).find(Boolean)]))
  const lines = []
  let columns = null, page = -1, continuation = null
  for (const row of rows) {
    if (row.page !== page) { columns = null; page = row.page; continuation = null }
    const headings = columnsFor(row)
    if (headings) { columns = headings; continuation = null; continue }
    const labeled = Object.fromEntries(Object.entries(lineFields).map(([key, pattern]) => [key, readField(row, pattern)]))
    if (labeled.sku) {
      lines.push(labeled)
      continuation = labeled
    } else if (continuation && /^\s*(?:qty|quantity|unit|uom|pack|price)\b/i.test(row.text)) {
      for (const [key, value] of Object.entries(labeled)) if (value && !continuation[key]) continuation[key] = value
    } else if (columns && !/^\s*(?:sub\s*total|total|tax|freight|shipping|balance)\b/i.test(row.text)) {
      const line = tableLine(row, columns)
      if (line) lines.push(line)
      continuation = null
    } else continuation = null
  }
  return { header, lines }
}
