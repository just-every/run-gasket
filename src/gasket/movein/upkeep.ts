import { insist } from '../core'
import { columns } from './csv'
import { cents } from './maintainx-work'

export const UPKEEP_ENTITIES = ['assets', 'work', 'pms'] as const
export type UpkeepEntity = typeof UPKEEP_ENTITIES[number]
type Cells = Record<string, string>

const ID_COLUMNS = {
  assets: ['Asset ID', 'ID'],
  work: ['Work Order ID', 'ID', 'Work Order #'],
  pms: ['Schedule ID', 'PM Schedule ID', 'PM ID', 'ID'],
}

export function upkeepIdColumns(entity: UpkeepEntity) { return ID_COLUMNS[entity] }

function dateTime(date: string, time = '') {
  // UpKeep's work-history template uses two-digit years. Read those as 2000–2099.
  const expanded = date.replace(/^(\d{1,2}\/\d{1,2}\/)(\d{2})(?=$|[,\s])/, (_, prefix, year) => `${prefix}20${year}`)
  if (!time || !expanded || /(?:T|\s)\d{1,2}:\d{2}/.test(expanded)) return expanded
  return `${expanded}${expanded.includes('/') ? ' ' : 'T'}${time}`
}

const weekday = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su']

/** Adapt UpKeep's asset, work/history and PM schedule columns to the native spreadsheet validators. */
export function mapUpkeep(entity: UpkeepEntity, raw: Cells): Cells {
  const header = Object.keys(raw), values = Object.values(raw), read = columns(header)
  const get = (...names: string[]) => names.map(name => read.get(values, name)).find(Boolean) ?? ''
  const id = get(...ID_COLUMNS[entity])
  if (entity === 'assets') {
    insist(!get('Parent Asset ID', 'Parent Asset Name'), 'Parent asset placement requires review before importing this asset')
    return {
      ...raw, 'Source ID': id, Tag: get('Asset Tag', 'Barcode') || (id ? `UK-${id}` : ''),
      Name: get('Asset Name', 'Name'), Location: get('Location Name', 'Location'),
      Serial: get('Serial Number', 'Serial'), Notes: get('Description', 'Additional Information'),
      Category: get('Category'), Criticality: get('Criticality'),
    }
  }

  const assetId = get('Asset ID'), assetName = get('Asset Name', 'Asset'), location = get('Location Name', 'Location')
  const target = { 'Asset ID': assetId || assetName, 'Asset lookup': assetId ? 'id' : 'name', Location: assetId || assetName ? '' : location }

  if (entity === 'work') {
    const sourceStatus = get('Work Order Status', 'Status')
    const status = sourceStatus.toLowerCase().replace(/\s+/g, '_')
    const completed = /^(complete|completed|closed|done)$/.test(status)
    insist(completed || status === 'open' || status === 'in_progress', `Unsupported UpKeep work status: ${sourceStatus || '(blank)'}. Supply Open, In Progress or Complete.`)
    const type = get('Work Order Type', 'Work Type').toLowerCase()
    const parts = get('Total Parts Cost', 'Parts Cost'), labor = get('Total Labor Cost', 'Total Time Cost', 'Labor Cost', 'Time Cost')
    const other = get('Additional Cost', 'Additional Costs', 'Other Cost'), total = get('Total Cost', 'Total Work Order Cost')
    for (const amount of [parts, labor, other, total]) insist(cents(amount) !== undefined, `Invalid UpKeep USD amount: ${amount}`)
    const priority = get('Priority', 'Work Order Priority').toLowerCase()
    return {
      ...raw, ...target, 'Source ID': id, Status: completed ? 'completed' : status,
      Title: get('Work Order Title', 'Title'), Description: get('Work Order Description', 'Description'),
      'Work type': /^(preventive|preventative)( maintenance)?$/.test(type) ? 'preventive' : completed && type === 'other' ? 'other' : 'corrective',
      'Created on': dateTime(get('Created On', 'Created At', 'Date Created', 'Created Date')),
      'Due date': dateTime(get('Due Date (Date)', 'Due Date'), get('Due Date (Time)')),
      'Completed on': dateTime(get('Completed On (Date)', 'Completed On', 'Completed Date', 'Date Completed', 'Completed At'), get('Completed On (Time)')),
      'Completed by': get('Completed By Email', 'Completed By'),
      Assignee: get('Assigned To Email', 'Assigned To', 'Primary Assignee ID', 'Assigned To ID'),
      Team: get('Team Assigned Name', 'Team Name', 'Team ID', 'Team'), Priority: ['medium', 'none', '-none-'].includes(priority) ? 'normal' : priority,
      'Estimate hours': get('Estimate Hours', 'Estimated Hours'),
      'Parts cost USD': parts, 'Labor cost USD': labor, 'Other cost USD': other || (!parts && !labor ? total : ''),
    }
  }

  const scheduleType = get('Schedule Type')
  insist(/^calendar$/i.test(scheduleType) && !get('Meter ID'), 'Only UpKeep calendar schedules can be imported')
  const frequency = get('This Reoccurs Every (Days/Weeks/Months/Years)', 'Frequency Unit').toLowerCase().replace(/[()]/g, '')
  const interval = get('This Reoccurs Every (Number)', 'Frequency')
  insist(/^\d+$/.test(interval) && /^(days?|weeks?)$/.test(frequency), 'Unsupported PM recurrence: use a whole number of days or weeks')
  insist(!get('Ends on Date', 'On Day(s) of Month', 'Inactive Periods'), 'PM end dates, days of month and inactive periods need a separate cutover review')
  const day = get('On Day(s) of Week').toLowerCase()
  const weekdayIndex = day ? weekday.indexOf(day) + 1 : 0
  insist(!day || (frequency.startsWith('week') && weekdayIndex), 'Only a single weekday can be imported on a weekly PM')
  const completion = get('Is Next Occurrence Based on Completion')
  insist(!completion || /^(yes|no)$/i.test(completion), 'Invalid PM completion cadence')
  const checklist = get('Checklist ID (separated by comma)', 'Checklist ID', 'Checklist')
  insist(!checklist.includes(','), 'PMs with multiple UpKeep checklists need a separate cutover review')
  insist(assetId || assetName || location || !get('Location ID'), `Unresolved location: ${get('Location ID')}. Supply its location name.`)
  return {
    ...raw, ...target, 'Source ID': id, Title: get('Work Order Name', 'PM Name', 'Title'), Checklist: checklist,
    'First due': dateTime(get('Next Due Date', 'Next Occurrence Date', 'Starts on Date')),
    'Every days': String(Number(interval) * (frequency.startsWith('week') ? 7 : 1)),
    Weekdays: weekdayIndex ? String(weekdayIndex) : '', Cadence: /^yes$/i.test(completion) ? 'completion' : 'fixed',
    Assignee: get('Primary Assignee ID', 'Assigned To Email', 'Assigned To'), Team: get('Team ID', 'Team Name'),
    'Estimate hours': get('Work Order Estimated Duration', 'Estimate Hours'), 'Observe closures': 'no', Active: 'no',
  }
}

export function upkeepRowId(entity: UpkeepEntity, raw: Cells) {
  const read = columns(Object.keys(raw)), values = Object.values(raw)
  return ID_COLUMNS[entity].map(name => read.get(values, name)).find(Boolean) ?? ''
}
