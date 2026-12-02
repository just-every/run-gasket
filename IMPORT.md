# Moving in from MaintainX

Gasket's first move-in kit reads MaintainX's own CSV exports, by the column names MaintainX documents. It runs on Base's import kit: a dry run that writes nothing, apply bound to the reviewed dry run, a durable journal with the original files retained, re-applying that adds nothing, and an undo that removes exactly one move-in.

## Get the MaintainX files

Export **CSV (Excel)** from **Reporting → Export Data**. Select the date ranges and columns you need. Supply one file per listed upload field. An unknown field, a duplicate file, colliding CSV column names, or extra cells beyond the header stop the preview.

| Upload field | MaintainX source |
| --- | --- |
| `assets` (required) | [Assets CSV](https://help.getmaintainx.com/export-asset-data). |
| `parts` | [Parts CSV](https://help.getmaintainx.com/export-part-data). |
| `readings` | [Meter Reading CSV](https://help.getmaintainx.com/export-meter-reading-data), Manual meters. |
| `work` | [Work Orders CSV](https://help.getmaintainx.com/export-work-order-data), with `ID`, `Title`, `Status`, `Created on`, `Due Date`, `Completed on`, asset/location and assignee columns. Use Reporting for a date range above the Work Orders table limit. |
| `assetStatus` | [Asset Status CSV](https://help.getmaintainx.com/export-asset-status-data). Include creation time, start, end and downtime type. |
| `users` (owner only) | [REST API v1](https://api.getmaintainx.com/v1/docs), the organization-scoped `GET /users?expand=role` list identifies people. For enrollment, collect `GET /users/{id}` for each listed person. Supply one original detail response or a JSON array of those response envelopes. If a detail is unavailable, keep the list row in the combined users page so its missing evidence appears in the receipt. |
| `plans` | [REST API v1](https://api.getmaintainx.com/v1/docs), saved response from `GET /maintenanceplans`. Plan rows appear in the receipt as requiring schedule mapping. |

For API lists, follow all pages in the authorized source extraction and combine their arrays with the final page's null `nextCursor` and `nextPageUrl`. Use one MaintainX organization per Gasket installation. Gasket reads the supplied files locally. It never requests a MaintainX key or fetches a source URL. The synthetic [rehearsal files](tests/gasket/fixtures/maintainx/) use these published columns and response envelopes.

## How Gasket carries the records

| Source | Gasket |
| --- | --- |
| Assets | The QR/barcode becomes the tag, or Gasket uses `MX-` plus the source ID. Name, location, serial, type and configured criticality carry into the register. Description and equipment details are kept in notes. Parent names remain in notes and appear in the receipt for hierarchy mapping. |
| Parts | The first part number becomes the native stock code. Quantities and minimums retain up to three decimal places. Opening stock is recorded in eaches. When the file omits a currency code, confirm the source organization uses USD and set `sourceCurrency` to `USD` in the preview and apply requests. This also applies to completed work costs. A dollar sign alone leaves the currency unconfirmed. An explicit non-USD currency, a missing quantity, or a total inconsistent with the opening quantity is refused. Alternate part numbers appear in the receipt. |
| Manual readings | Meter ID identifies a meter. The asset name must resolve uniquely. Counter units include hours, kilometres, miles, cycles and starts. Gasket checks counter order and preserves value and historical author. |
| Open or In Progress work | A native work order keeps its status, mapped priority and work type, source creation timestamp, due day, description and source assignment. An assignee name must match exactly one eligible Gasket assignee. When a roster is supplied, the name must identify one source person who was enrolled or matched. A namesake in the destination cannot take that assignment. Unknown or ambiguous assignees, unmapped team assignments and procedures that have no Gasket checklist mapping are rejected. |
| Done work | Completed work, including completion attribution and costs, becomes asset history. The receipt identifies recurrence as text only. No schedule, stock issue or review is triggered. Other source states without a matching workflow are reported. |
| Asset status | Completed Offline episodes with a known asset, ordered timestamps and a known downtime type become historical downtime. Ongoing outages and non-Offline status records appear in the receipt. |
| People | An explicitly supplied owner-reviewed roster enrolls standard Full Users with an email address, ordinary MaintainX authentication and evidence of current membership and a prior visit. A current detail must explicitly show `removedFromOrganization: false` and `customRole: null` to grant new access. List-only rows lack that evidence. Eligible people arrive as active Gasket maintainers. A matching administrator can retain an existing owner account. Pending, removed, unsupported roles, SSO, phone-only and duplicate people are reported. Gasket creates no invitation, invitation token or notification. Imported historical names alone grant no access. |

The site time zone applies to timestamps that carry an offset. Dates without an offset use the site clock. Choose `MDY` or `DMY` for slash dates. The original cells remain in the private journal. Site-local history and reading timestamps have minute precision, and native work has a due day.

## Run and reconcile

In **More → Move in from MaintainX**, upload the files and choose **Dry run**. An agent with a current owner session can make the same requests through the [JSON API](API.md#maintainx-move-in). The dry run shows counts per entity, rejected rows with source IDs and reasons, and field-level attention. Review the receipt before apply. Take an installation restore point before applying to a site that already holds data.

Apply is bound to the reviewed fingerprint. Continue a checkpointed import until its state is `completed`. Reapply the same files to return the same job. Preview flags changed source IDs or mappings that conflict with earlier journal entries, and apply refuses those plans before writes. The journal retains the original uploads and receipt. Undo is available until someone edits or builds on the imported records. Sign-in or later access changes can prevent undo of an imported account.

Confirm counts through the register, parts, people, work and asset history. Original attachment bytes, typed inspection answers, independently reviewed sign-offs, work team mappings and recurring plan rules require separate migration. Preserve source access while those gaps are resolved. A receipt with rejected rows or unmapped fields is evidence of an incomplete move.

## Generic spreadsheets

**Move in → Import a spreadsheet** publishes CSV, XLS and XLSX templates for assets, parts, locations, preventive schedules and open or completed work. Choose the record type for a single-sheet file. Multi-sheet workbooks use the sheet names `assets`, `parts`, `locations`, `pms` and `work`. Import register records before PMs that reference them; PMs use existing checklists. Source IDs are stable text identifiers. A duplicate ID is rejected rather than merged into a second native record.

Preview writes nothing. It shows accepted native values, rejected rows and retained historical people. Correct the file or expand **Source mapping** to select existing assets, assignees, teams and custom fields, then review again. Applying is bound to that reviewed fingerprint. The journal saves large imports in bounded batches; **Continue import** resumes its checkpoint. **Reconcile rows** pages through every current native record together with its exact retained source row. Repeating an apply adds no duplicate work. An unchanged import can be undone; edits or subsequent dependent records refuse removal.

- Open work uses `open` or `in_progress`; completed, closed or done rows become historical work. Open work requires a creation time, due date, current assignable person when named, and current team membership. Unknown people must be mapped before open work is accepted. Historical people and team names remain source text and create no accounts or grants.
- ISO dates, ISO timestamps and slash dates are accepted. Choose month-first or day-first for slash dates. Dates without an offset use the site's clock; offset-bearing timestamps are converted to it. Native history timestamps have minute precision; the exact original cell remains in the reconciliation. Excel date cells are decoded explicitly. Invalid dates and spreadsheet formulas are refused.
- Text identifiers and displayed numeric codes retain leading zeros. Parts require their explicit unit, including US or SI units; no conversion is inferred. Quantities allow three decimal places. Costs are USD cents, with blank costs retained as unknown.
- Existing asset, part and location fields use ASSET-009 validation and category rules. Exact, unique column-name matches are selected automatically; source mapping can select another column. Open work fields use their current names, optionally prefixed with `Custom: `. Required fields and invalid choices are refused. Historical work retains typed custom values with its history details. Unmapped columns remain in the retained source row.
- Locations require a named enabled authenticated portal. Public portals are refused. PMs use the ordinary calendar and crew validators and an explicit `Active` value of yes or no. Importing a schedule does not generate work. Historical consumption is retained as source text: it never issues stock, creates work, or sends a notification.

Original spreadsheets remain in the import kit's private journal. The import, templates and reconciliation require current move-in permission at every door. No delivery provider is used.
