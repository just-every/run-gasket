/** Every table that records work on a work order, with the column naming who recorded it. */
export const RECORDERS = [['gk_safety_attestations', 'signer'], ['gk_time_entries', 'recorded_by'], ['gk_result_log', 'recorded_by'], ['gk_readings', 'entered_by'], ['gk_part_moves', 'actor'], ['gk_downtime', 'recorded_by'], ['gk_findings', 'recorded_by'], ['gk_evidence', 'uploaded_by'], ['gk_work_tools', 'recorded_by'], ['gk_annotations', 'created_by']]

/** Use internal column names or numbered SQL parameters for both arguments. */
export function recordedWorkSql(work: string, member: string) {
  return `(${RECORDERS.map(([table, column]) => `EXISTS(SELECT 1 FROM ${table} r WHERE r.work_order_id = ${work} AND r.${column} = ${member})`).join(' OR ')})`
}
