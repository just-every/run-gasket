// MIG-002 (slice): MaintainX's work-order export (Work Orders → Export → CSV,
// MaintainX's documented column names) moves completed work in as asset
// history: its MaintainX ID, title, work type, completion time and who
// completed it, assignees, categories, recurrence and costs. History never
// reruns: it raises no work, moves no schedule and enters no review.
import type { Json } from '../../modules/import-kit/src/d1/index'

export const WORK_NEEDS = ['ID', 'Title', 'Status', 'Completed on']
const DONE = /^(done|completed?)$/i

/** MaintainX Work Type: Preventive stays preventive, Reactive (or Corrective) is corrective, anything else is other. */
export const workKind = (text: string) => /^preventive$/i.test(text) ? 'preventive' : /^(reactive|corrective)$/i.test(text) ? 'corrective' : 'other'

/** A MaintainX money cell ("$1,234.50", "86", blank) in whole cents; blank is not recorded; anything else is refused. */
export function cents(text: string): number | null | undefined {
  if (!text.trim()) return null
  const value = text.trim().replace(/^\$\s*/, '')
  if (!/^\d{1,3}(,\d{3})*(\.\d{1,2})?$|^\d+(\.\d{1,2})?$/.test(value)) return undefined
  const [whole, fraction = ''] = value.replace(/,/g, '').split('.')
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return Number.isSafeInteger(amount) ? amount : undefined
}

export interface WorkContext {
  /** Reads `Completed on` the way the move-in reads dates (month-first or day-first). */
  parse: (text: string) => string | null
  today: string
  /** The asset a row names: by `Asset ID` when present, else by exact `Asset` name. */
  assetFor: (assetId: string, assetName: string) => { id: string } | { refused: string }
}

/** One work-order export row as a history effect, or the reason it is refused. */
export function mapWork(get: (name: string) => string, context: WorkContext): { value: Record<string, Json> } | { refused: string } {
  const id = get('ID'), title = get('Title')
  if (!title) return { refused: 'no work order title' }
  if (!DONE.test(get('Status'))) return { refused: `work order ${id} is ${get('Status') || 'not done'} in MaintainX: only completed work moves in as history; raise open work in Gasket` }
  const completedOn = context.parse(get('Completed on'))
  if (!completedOn) return { refused: `Completed on "${get('Completed on')}" is not a date and time Gasket can read` }
  if (completedOn > context.today) return { refused: 'completion is dated in the future' }
  const asset = context.assetFor(get('Asset ID'), get('Asset'))
  if ('refused' in asset) return asset
  const costs: Record<string, number | null> = {}
  for (const [key, column] of [['partsCents', 'Total Parts Cost'], ['laborCents', 'Total Time Cost'], ['otherCents', 'Additional Costs']] as const) {
    const amount = cents(get(column))
    if (amount === undefined) return { refused: `${column} "${get(column)}" is not an amount in dollars and cents` }
    costs[key] = amount
  }
  return { value: {
    asset: asset.id, sourceRef: id, title, kind: workKind(get('Work Type')), description: get('Description') || null, completedOn,
    completedBy: get('Completed by') ? `MaintainX: ${get('Completed by')}` : null, assignedTo: get('Assigned to') || null,
    categories: get('Categories') || null, recurrence: get('Recurrence') || get('Schedule') || null, ...costs,
  } }
}

export const isOpenWork = (status: string) => /^(open|in[ _]progress)$/i.test(status)

/** Native work uses a single assignee and a site-local due day. Refuse rows whose current obligation cannot be represented. */
export function mapOpenWork(get: (name: string) => string, context: WorkContext & {
  creationTime: (text: string) => number | null
  assigneeFor: (name: string) => string | null
}): { value: Record<string, Json> } | { refused: string } {
  const id = get('ID'), title = get('Title'), status = get('Status')
  const refuse = (reason: string) => ({ refused: `work order ${id} is ${status} in MaintainX: ${reason}` })
  if (!title) return refuse('no work order title')
  const createdAt = context.creationTime(get('Created on'))
  const due = context.parse(get('Due Date'))
  if (createdAt === null || !due) return refuse('a valid nonfuture Created on and Due Date are required for open work')
  const asset = get('Asset ID') || get('Asset') ? context.assetFor(get('Asset ID'), get('Asset')) : null
  const location = asset ? null : get('Location')
  if (asset && 'refused' in asset) return refuse(asset.refused)
  if (!asset && !location) return refuse('no asset or location')
  const assignedTo = get('Assigned to')
  const assignee = assignedTo ? context.assigneeFor(assignedTo) : null
  if (assignedTo && !assignee) return refuse('Assigned to must resolve to exactly one active, assignable Gasket member')
  if (get('Procedure Name') || get('Procedure Template ID')) return refuse('attached procedure must be mapped before this work can run')
  if (get('Teams Assigned to')) return refuse('team assignments need a reviewed Gasket team mapping')
  const kind = workKind(get('Work Type'))
  if (kind === 'other') return refuse('Work Type has no native open-work equivalent')
  const priority = get('Priority').toLowerCase()
  const priorities: Record<string, string> = { '': 'normal', none: 'normal', medium: 'normal', high: 'high', low: 'low' }
  if (!Object.hasOwn(priorities, priority)) return refuse('Priority has no native equivalent')
  return { value: {
    asset_id: asset?.id ?? null, location, title, description: get('Description') || null, kind, due_date: due.slice(0, 10),
    assignee_id: assignee, team_id: null, priority: priorities[priority], estimate_minutes: null,
    status: /^open$/i.test(status) ? 'open' : 'in_progress', created_at: createdAt,
    created_by: get('Created by') ? (context.assigneeFor(get('Created by')) ?? `MaintainX: ${get('Created by')}`) : 'MaintainX',
    version: 1,
  } }
}
