// Normalize UpKeep exports while retaining the original values for reconciliation.
import { insist, type Row } from '../core'
import { columnKey } from './csv'
import type { SheetKind } from './generic-mapping'

const SOURCE_IDS = {
  assets: ['Asset ID', 'ID'],
  work: ['Work Order ID', 'ID'],
  pms: ['Schedule ID', 'PM Schedule ID', 'ID'],
} as const

export type UpkeepKind = keyof typeof SOURCE_IDS
export const isUpkeepKind = (kind: SheetKind): kind is UpkeepKind => Object.hasOwn(SOURCE_IDS, kind)

type Get = (...names: string[]) => string

export function upkeepColumns(kind: UpkeepKind, header: string[]) {
  const names = new Map(header.map(name => [columnKey(name), name]))
  insist(names.size === header.length && !names.has(''), 'UpKeep export has ambiguous or empty column names')
  insist(SOURCE_IDS[kind].some(id => names.has(columnKey(id))), `UpKeep ${kind}: include the ${SOURCE_IDS[kind][0]} column`)
  return (cells: Record<string, string>) => {
    const used = new Set<string>()
    const read = (mark: boolean, aliases: string[]) => {
      for (const alias of aliases) {
        const name = names.get(columnKey(alias))
        const value = name === undefined ? '' : cells[name].trim()
        if (!value) continue
        if (mark) used.add(name!)
        return value
      }
      return ''
    }
    return {
      get: (...aliases: string[]) => read(false, aliases),
      use: (...aliases: string[]) => read(true, aliases),
      originalOnly: () => header.filter(name => cells[name].trim() && !used.has(name)),
    }
  }
}

export const upkeepSourceId = (kind: UpkeepKind, get: Get) => get(...SOURCE_IDS[kind])

function splitDate(date: string, time = '') {
  // UpKeep's work-history template uses two-digit years. Treat those as 2000–2099.
  const expanded = date.replace(/^(\d{1,2}\/\d{1,2}\/)\d{2}(?=$|[ ,])/, match => `${match.slice(0, -2)}20${match.slice(-2)}`)
  if (!expanded || !time || /[ T]\d{1,2}:/.test(expanded)) return expanded
  return `${expanded}${/^\d{4}-/.test(expanded) ? 'T' : ' '}${time}`
}

const cost = (value: string) => value.replace(/^USD\s*/i, '').replace(/\s+USD$/i, '')
const weekdays = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su']
const statusOf = (value: string) => value.toLowerCase().replaceAll('_', ' ').split(/\s+-\s+/, 1)[0]
const statusColumns = ['Work Order Status', 'Status']

export function upkeepRow(kind: UpkeepKind, get: Get, use: Get): Record<string, string> {
  const sourceId = upkeepSourceId(kind, use)
  if (kind === 'assets') return {
    'Source ID': sourceId,
    Tag: use('Barcode', 'QR Code', 'Asset Tag') || `UK-${sourceId}`,
    Name: use('Name', 'Asset Name'),
    Location: use('Location Name', 'Location'),
    Category: use('Category', 'Asset Category'),
    Serial: use('Serial Number'),
    Model: use('Model'),
    Level: use('Asset Level', 'Level'),
    Parent: use('Parent Asset ID', 'Parent Asset Name', 'Parent Asset'),
    Notes: [use('Description'), use('Additional Information')].filter(Boolean).join('\n'),
  }

  const asset = use('Asset ID', 'Asset Name', 'Asset')
  const status = statusOf(get(...statusColumns))
  const history = /^(complete[d]?|closed|done)$/.test(status)
  const location = !asset && !history ? get('Location Name', 'Location') : ''
  const links = {
    'Source ID': sourceId,
    'Asset ID': asset,
    Location: location,
    Assignee: use('Primary Assignee ID', 'Assigned To Email', 'Primary Assignee Email', 'Assigned To', 'Primary Assignee'),
    Team: use('Team ID', 'Team Assigned Name', 'Team Name', 'Team'),
  }
  if (kind === 'pms') {
    use('Schedule Type')
    const explicitDays = use('Every Days')
    const rule = explicitDays ? get : use
    const unit = rule('This Reoccurs Every (Days/Weeks/Months/Years)', 'Frequency Unit', 'Recurrence Unit').toLowerCase().replace(/\(s\)$|s$/g, '')
    const interval = rule('This Reoccurs Every (Number)', 'Frequency Interval', 'Recurrence Interval')
    const days = explicitDays || (/^\d+$/.test(interval) && ['day', 'week'].includes(unit) ? String(Number(interval) * (unit === 'week' ? 7 : 1)) : '')
    const months = /^\d+$/.test(interval) && ['month', 'year'].includes(unit) ? String(Number(interval) * (unit === 'year' ? 12 : 1)) : ''
    const next = use('Next Due Date', 'Next Scheduled Date')
    return {
      ...links,
      Title: use('Work Order Name', 'PM Name', 'Title', 'Name'),
      Checklist: use('Checklist ID (separated by comma)', 'Checklist ID', 'Checklist Name', 'Checklist'),
      'Every days': days,
      'Every months': months,
      'Month day': use('On Day(s) of Month'),
      'First due': splitDate(next || use('Starts on Date', 'Start Date')),
      'Has next due': next ? 'yes' : 'no',
      Cadence: /^yes$/i.test(use('Is Next Occurrence Based on Completion')) ? 'completion' : 'fixed',
      Weekdays: use('On Day(s) of Week').split(/[\s,;]+/).filter(Boolean).map(day => String(weekdays.indexOf(day.toLowerCase()) + 1)).join(','),
      'Observe closures': 'no',
      'Estimate hours': use('Work Order Estimated Duration', 'Estimate Hours'),
      Active: 'no',
    }
  }

  // Keep custom suffixes in the original row when only the parent status maps.
  if (status === 'on hold' || !/\s+-\s+/.test(get(...statusColumns))) use(...statusColumns)
  if (status === 'on hold') use('Custom Work Order Status')
  const dateAndTime = (date: string, time: string) =>
    splitDate(date, date && !/[ T]\d{1,2}:/.test(date) ? use(time) : '')
  const category = (history ? use : get)('Category', 'Work Order Category')
  const workType = get('Work Type')
  if (/^(preventive|preventative|reactive|corrective)$/i.test(workType)) use('Work Type')
  const parts = history ? cost(use('Parts Cost', 'Total Parts Cost', 'Parts Cost USD')) : ''
  const labor = history ? cost(use('Labor Cost', 'Total Labor Cost', 'Time Cost', 'Total Time Cost', 'Labor Cost USD')) : ''
  const additional = history ? cost(use('Additional Cost', 'Additional Costs', 'Other Cost', 'Other Cost USD')) : ''
  const created = history ? '' : use('Created On', 'Created At', 'Date Created', 'Created Date')
  return {
    ...links,
    Title: use('Work Order Title', 'Title', 'Name'),
    Description: use('Work Order Description', 'Description'),
    Status: history ? 'completed' : status === 'in progress' ? 'in_progress' : status,
    'Work type': /prevent/i.test(workType || category) ? 'preventive' : 'corrective',
    Category: category,
    'Created on': history ? '' : created ? splitDate(created) : dateAndTime(use('Start Date (Date)', 'Start Date'), 'Start Date (Time)'),
    'Due date': history ? '' : splitDate(use('Due Date (Date)', 'Due Date', 'Due On')),
    'Completed on': history ? dateAndTime(use('Completed On (Date)', 'Completed On', 'Date Completed', 'Completed Date', 'Completion Date', 'Completed At'), 'Completed On (Time)') : '',
    'Completed by': history ? use('Completed By Email', 'Completed By') : '',
    Priority: history ? '' : use('Priority').toLowerCase().replace(/^(medium|-?none-?)$/, 'normal'),
    'Estimate hours': history ? '' : use('Estimate Hours', 'Estimated Hours'),
    'Parts cost USD': parts,
    'Labor cost USD': labor,
    'Other cost USD': additional || (history && !parts && !labor ? cost(use('Total Cost', 'Work Order Cost')) : ''),
  }
}

export function validateUpkeepRow(kind: UpkeepKind, get: Get, cells: Record<string, string>) {
  const files = get('File ID', 'File IDs', 'Attachment ID', 'Attachment IDs')
  insist(!files, `Unresolved UpKeep file IDs: ${files}`)
  if (kind === 'assets') return
  const location = get('Location ID')
  insist(!location || cells['Asset ID'] || cells.Location, `Unresolved UpKeep location: ${location}`)
  if (kind === 'work') {
    insist(['open', 'in_progress', 'completed', 'on hold'].includes(cells.Status), `Unsupported UpKeep work status: ${cells.Status || '(blank)'}`)
    return
  }
  const schedule = get('Schedule Type')
  insist((!schedule || /^calendar$/i.test(schedule)) && !get('Meter ID'), 'Only UpKeep calendar PMs can be imported')
  insist(Boolean(cells['Every days']) !== Boolean(cells['Every months']), 'UpKeep calendar PMs need one positive day, week, month or year interval')
  const completion = get('Is Next Occurrence Based on Completion')
  insist(!completion || /^(yes|no)$/i.test(completion), 'UpKeep PM completion cadence must be Yes or No')
  insist(!cells.Weekdays.includes(','), 'PMs that repeat on multiple weekdays need a calendar mapping before import')
  insist(!cells['Month day'] || (cells['Every months'] && cells.Cadence === 'fixed'),
    'A day-of-month rule needs a fixed month or year interval')
  insist(!cells.Weekdays || cells['Every days'], 'A weekday rule needs a day or week interval')
  insist(!get('Ends on Date', 'Inactive Periods'), 'PM end dates and inactive periods need a calendar mapping before import')
}

export function resolveUpkeepAsset(reference: string, mapped: string | undefined, sourceTarget: string | undefined, assets: Row[]) {
  const matches = assets.filter(asset => mapped ? asset.id === mapped
    : sourceTarget ? asset.id === sourceTarget : asset.name.toLowerCase() === reference.toLowerCase())
  insist(matches.length === 1, `Unknown or ambiguous UpKeep asset: ${reference}`)
  return matches[0].id
}

export const UPKEEP_SCOPE = [
  'Upload one export at a time. Import assets first, then work orders or calendar PMs. Calendar PMs use day, week, month or year intervals and stay paused for cutover.',
  'Historical people stay as source text. Open work needs a due date and a creation or start date. Gasket stores due days and completion times to the minute. Two-digit years are read as 2000–2099.',
  'List asset parents before their children. Original attachments, parts, meters, and PM rules outside the listed calendar intervals need separate migration.',
]
