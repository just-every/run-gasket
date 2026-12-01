// Normalize UpKeep export columns while the journal retains the unmodified source row.
import { insist, type Row } from '../core'
import { columns } from './csv'
import type { SheetKind } from './generic-mapping'

const SOURCE_IDS = {
  assets: ['Asset ID', 'ID'],
  work: ['Work Order ID', 'ID'],
  pms: ['Schedule ID', 'PM Schedule ID', 'ID'],
} as const

export type UpkeepKind = keyof typeof SOURCE_IDS
export const isUpkeepKind = (kind: SheetKind): kind is UpkeepKind => Object.hasOwn(SOURCE_IDS, kind)

export function upkeepColumns(kind: UpkeepKind, header: string[]) {
  const read = columns(header)
  insist(SOURCE_IDS[kind].some(id => read.has(id)), `UpKeep ${kind}: include the ${SOURCE_IDS[kind][0]} column`)
  return (cells: Record<string, string>) => {
    const values = header.map(name => cells[name])
    return (...names: string[]) => names.map(name => read.get(values, name)).find(Boolean) ?? ''
  }
}

type Get = (...names: string[]) => string
export const upkeepSourceId = (kind: UpkeepKind, get: Get) => get(...SOURCE_IDS[kind])

function splitDate(date: string, time = '') {
  // UpKeep's work-history template uses two-digit years. Treat those as 2000–2099.
  const expanded = date.replace(/^(\d{1,2}\/\d{1,2}\/)\d{2}(?=$|[ ,])/, match => `${match.slice(0, -2)}20${match.slice(-2)}`)
  if (!expanded || !time || /[ T]\d{1,2}:/.test(expanded)) return expanded
  return `${expanded}${/^\d{4}-/.test(expanded) ? 'T' : ' '}${time}`
}

const cost = (value: string) => value.replace(/^USD\s*/i, '').replace(/\s+USD$/i, '')
const weekdays = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su']

export function upkeepRow(kind: UpkeepKind, get: Get): Record<string, string> {
  const sourceId = upkeepSourceId(kind, get)
  if (kind === 'assets') return {
    'Source ID': sourceId,
    Tag: get('Barcode', 'QR Code', 'Asset Tag') || `UK-${sourceId}`,
    Name: get('Name', 'Asset Name'),
    Location: get('Location Name', 'Location'),
    Category: get('Category', 'Asset Category'),
    Serial: get('Serial Number'),
    Notes: [get('Description'), get('Additional Information')].filter(Boolean).join('\n'),
  }

  const asset = get('Asset ID', 'Asset Name', 'Asset')
  const location = get('Location Name', 'Location')
  const links = {
    'Source ID': sourceId,
    'Asset ID': asset,
    Location: asset ? '' : location,
    Assignee: get('Primary Assignee ID', 'Assigned To Email', 'Primary Assignee Email', 'Assigned To', 'Primary Assignee'),
    Team: get('Team ID', 'Team Assigned Name', 'Team Name', 'Team'),
  }
  if (kind === 'pms') {
    const unit = get('This Reoccurs Every (Days/Weeks/Months/Years)', 'Frequency Unit', 'Recurrence Unit').toLowerCase().replace(/\(s\)$|s$/g, '')
    const interval = get('This Reoccurs Every (Number)', 'Frequency Interval', 'Recurrence Interval')
    const days = get('Every Days') || (/^\d+$/.test(interval) && ['day', 'week'].includes(unit) ? String(Number(interval) * (unit === 'week' ? 7 : 1)) : '')
    return {
      ...links,
      Title: get('Work Order Name', 'PM Name', 'Title', 'Name'),
      Checklist: get('Checklist ID (separated by comma)', 'Checklist ID', 'Checklist Name', 'Checklist'),
      'Every days': days,
      'First due': splitDate(get('Next Due Date', 'Next Scheduled Date', 'Starts on Date', 'Start Date')),
      Cadence: /^yes$/i.test(get('Is Next Occurrence Based on Completion')) ? 'completion' : 'fixed',
      Weekdays: get('On Day(s) of Week').split(/[\s,;]+/).filter(Boolean).map(day => String(weekdays.indexOf(day.toLowerCase()) + 1)).join(','),
      'Observe closures': 'no',
      'Estimate hours': get('Work Order Estimated Duration', 'Estimate Hours'),
      Active: 'no',
    }
  }

  const status = get('Work Order Status', 'Status')
  const lower = status.toLowerCase().replaceAll('_', ' ')
  const created = get('Created On', 'Created At', 'Date Created', 'Created Date')
  const parts = cost(get('Parts Cost', 'Total Parts Cost', 'Parts Cost USD'))
  const labor = cost(get('Labor Cost', 'Total Labor Cost', 'Time Cost', 'Total Time Cost', 'Labor Cost USD'))
  const additional = cost(get('Additional Cost', 'Additional Costs', 'Other Cost', 'Other Cost USD'))
  return {
    ...links,
    Title: get('Work Order Title', 'Title', 'Name'),
    Description: get('Work Order Description', 'Description'),
    Status: /^(complete[d]?|closed|done)(?:$|\s+-\s+)/.test(lower) ? 'completed'
      : /^in progress(?:$|\s+-\s+)/.test(lower) ? 'in_progress'
      : /^open(?:$|\s+-\s+)/.test(lower) ? 'open' : status,
    'Work type': /prevent/i.test(get('Work Type', 'Category')) ? 'preventive' : 'corrective',
    Category: get('Category', 'Work Order Category'),
    'Created on': created ? splitDate(created) : splitDate(get('Start Date (Date)', 'Start Date'), get('Start Date (Time)')),
    'Due date': splitDate(get('Due Date (Date)', 'Due Date', 'Due On'), get('Due Date (Time)')),
    'Completed on': splitDate(get('Completed On (Date)', 'Completed On', 'Date Completed', 'Completed Date', 'Completion Date', 'Completed At'), get('Completed On (Time)')),
    'Completed by': get('Completed By Email', 'Completed By'),
    Priority: get('Priority').toLowerCase().replace(/^(medium|-?none-?)$/, 'normal'),
    'Estimate hours': get('Estimate Hours', 'Estimated Hours'),
    'Parts cost USD': parts,
    'Labor cost USD': labor,
    'Other cost USD': additional || (!parts && !labor ? cost(get('Total Cost', 'Work Order Cost')) : ''),
  }
}

export function validateUpkeepRow(kind: UpkeepKind, get: Get, cells: Record<string, string>) {
  if (kind === 'assets') {
    const parent = get('Parent Asset ID', 'Parent Asset Name', 'Parent Asset')
    insist(!parent, `Parent asset ${parent} needs hierarchy mapping before import`)
    return
  }
  const location = get('Location ID')
  insist(!location || cells['Asset ID'] || cells.Location, `Unresolved location ${location}: include its location name`)
  if (kind === 'work') {
    const files = get('File ID', 'File IDs')
    insist(!files, `Unresolved UpKeep file IDs: ${files}`)
    insist(['open', 'in_progress', 'completed'].includes(cells.Status), `Unsupported UpKeep work status: ${cells.Status || '(blank)'}`)
    return
  }
  const schedule = get('Schedule Type')
  insist((!schedule || /^calendar$/i.test(schedule)) && !get('Meter ID'), 'Only UpKeep calendar PMs can be imported')
  insist(cells['Every days'], 'UpKeep calendar PMs need a day or week interval')
  insist(!cells.Weekdays.includes(','), 'PMs that repeat on multiple weekdays need a calendar mapping before import')
  insist(!get('On Day(s) of Month'), 'Day-of-month PM rules need a calendar mapping before import')
  insist(!get('Ends on Date', 'Inactive Periods'), 'PM end dates and inactive periods need a calendar mapping before import')
  insist(!cells.Checklist.includes(','), 'Choose one Gasket checklist before importing this PM')
}

export function resolveUpkeepAsset(reference: string, mapped: string | undefined, sourceTarget: string | undefined, assets: Row[]) {
  const matches = assets.filter(asset => mapped ? asset.id === mapped
    : sourceTarget ? asset.id === sourceTarget : asset.name.toLowerCase() === reference.toLowerCase())
  insist(matches.length === 1, `Unknown or ambiguous UpKeep asset: ${reference}`)
  return matches[0].id
}

export const UPKEEP_SCOPE = [
  'Upload one export at a time. Import assets first, then work orders or calendar PMs. Calendar PMs use day or week intervals and stay paused for cutover.',
  'Work goes into All open or asset history. Historical people stay as source text. An open work order needs a due date and a creation or start date.',
  'Parent links, original attachments, parts, meters, and PM rules outside the listed calendar intervals need separate migration.',
]
