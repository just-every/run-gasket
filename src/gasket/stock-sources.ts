import type { Bindings } from '../auth.server'
import { type Actor } from './actor'
import { all } from './core'
import { fromMilli } from './quantity'

// Receipt movements include inspection release and supplier returns. Work traces
// add issues and usable returns; damaged returns do not replenish their source.
const ON_HAND = `(SELECT COALESCE(SUM(quantity_milli),0) FROM gk_part_moves WHERE receipt_line_id=l.id) +
 (SELECT COALESCE(SUM(CASE WHEN q.return_id IS NULL THEN m.quantity_milli ELSE 0 END),0)
 FROM gk_controlled_moves c JOIN gk_part_moves m ON m.id=c.move_id
 LEFT JOIN gk_work_return_quarantine q ON q.return_id=m.id WHERE c.receipt_line_id=l.id)`
const reserved = (othersOnly: boolean) => `(SELECT COALESCE(SUM(remaining_milli),0) FROM gk_open_reservation_picks
 WHERE receipt_line_id=l.id${othersOnly ? ' AND work_order_id<>?' : ''})`
const available = (othersOnly: boolean) => `(${ON_HAND} - ${reserved(othersOnly)})`
const PICKABLE = `(l.expires_on='' OR l.expires_on>=?) AND NOT EXISTS(SELECT 1 FROM gk_receipt_trace_holds WHERE receipt_line_id=l.id)`

/** Binds the excluded work order (if any), then the receipt line. For the write batch. */
export const sourceAvailable = (othersOnly = false) => `(SELECT ${available(othersOnly)} FROM gk_receipt_lines l WHERE l.id=?)`
/** Binds a receipt line and the site's local day. */
export const SOURCE_PICKABLE = `EXISTS(SELECT 1 FROM gk_receipt_lines l WHERE l.id=? AND ${PICKABLE})`

/** Receipt stock to exclude from the untracked shelf pool. Binds a part ID. */
export const SOURCED_ON_HAND = `(SELECT COALESCE(SUM(MAX(0,${ON_HAND})),0) FROM gk_stock_receipt_lines l WHERE l.part_id=?)`
/** Source commitments. Binds the excluded work order (if any), then the part ID. */
export const sourcedReserved = (othersOnly = false) =>
  `(SELECT COALESCE(SUM(${reserved(othersOnly)}),0) FROM gk_stock_receipt_lines l WHERE l.part_id=?)`

type StockSource = {
  id: string; part_id: string; receipt_id: string; bin: string; lot: string; serial: string; expires_on: string
  number: string; name: string; unit: string; reconciliationRequired: string | null
  on_hand_milli: number; reserved_milli: number
}

export async function stockSources(env: Bindings, actor: Actor, part?: string, workOrder?: string) {
  const rows = await all<StockSource>(env, `SELECT l.id,l.part_id,l.receipt_id,l.bin,l.lot,l.serial,original.expires_on,p.number,p.name,p.unit,
    (SELECT reason FROM gk_receipt_trace_holds WHERE receipt_line_id=l.id) AS reconciliationRequired,
    ${ON_HAND} AS on_hand_milli,${reserved(Boolean(workOrder))} AS reserved_milli
    FROM gk_stock_receipt_lines l JOIN gk_receipt_lines original ON original.id=l.id JOIN gk_parts p ON p.id=l.part_id
    ${part ? 'WHERE l.part_id=?' : ''} ORDER BY l.bin='',l.bin,l.lot,l.serial,l.id`,
  ...(workOrder ? [workOrder] : []), ...(part ? [part] : []))
  return rows.map(row => {
    const expired = Boolean(row.expires_on && row.expires_on < actor.today)
    const available_milli = expired || row.reconciliationRequired ? 0 : row.on_hand_milli - row.reserved_milli
    return { ...row, available_milli, onHand: fromMilli(row.on_hand_milli), reserved: fromMilli(row.reserved_milli), available: fromMilli(available_milli), expired }
  })
}
