# Moving in to Gasket

## MaintainX

Gasket's first move-in kit reads MaintainX's own CSV exports, by the column names MaintainX documents. It runs on Base's import kit: a dry run that writes nothing, apply bound to the reviewed dry run, a durable journal with the original files retained, re-applying that adds nothing, and an undo that removes exactly one move-in.

For the Limble asset list, see [Move in from Limble](docs/move-in-limble.md).

## Export from MaintainX

From **Reporting → Export Data**, export as **CSV (Excel)** with all columns:

1. **Assets** (required). Gasket reads `ID`, `Name`, `Location`, `QR/Barcode`, `Serial Number`, `Teams Assigned to`, `Types`, `Criticality`, `Status`, `Parent`, `Description`, `Manufacturer`, `Model` and `Year`.
2. **Parts** (optional). Gasket reads `ID`, `Name`, `Part Numbers`, `Quantity`, `Minimum Quantity` and `Location`.
3. **Meter readings** for manual meters (optional). Gasket reads `Meter ID`, `Meter Name`, `Asset Name`, `Unit of Measure (U/M)`, `Reading`, `Entered On` and `Entered By`.
4. **Work orders** (optional, MIG-002), from **Work Orders → Export → CSV** with all columns, one file per date range. Gasket reads `ID`, `Title`, `Status`, `Work Type`, `Description`, `Asset`, `Asset ID`, `Completed on`, `Completed by`, `Assigned to`, `Categories`, `Recurrence` (or `Schedule`), `Total Parts Cost`, `Total Time Cost` and `Additional Costs`.

## How rows map

| MaintainX | Gasket | Rule |
| --- | --- | --- |
| Asset `QR/Barcode` (else `MX-` + `ID`) | Asset tag | A tag already used by an asset entered in Gasket, or by another row, is rejected. |
| `Name`, `Location`, `Serial Number`, `Types` (first) | Name, location, serial, category | A row without a name or location is rejected. |
| `Teams Assigned to` (first team) | Custodian | Listed as a gap: change it to the responsible person. |
| `Criticality` | Criticality level | The active level whose key, label or import name (under Codes) equals it, ignoring case; blank is Normal; anything else is rejected. |
| `Parent`, `Description`, `Manufacturer`/`Model`/`Year` | Notes | The parent is kept as a note and listed for attention so a lead can recreate the relationship in Gasket. |
| `Status` Offline | — | Listed for attention: record downtime in Gasket if it is still down. |
| Part `Part Numbers` (first, else `MX-` + `ID`), `Name`, `Location` | Part | Unit is `each` (MaintainX has no unit column). |
| `Quantity`, `Minimum Quantity` | Opening stock movement, minimum | Up to three decimal places; anything else is rejected. |
| Reading `Meter ID` | Meter on the asset whose name matches `Asset Name` | The asset must be in the same move-in or already in Gasket, and the name must match exactly one asset. Units of hours, kilometres, miles, cycles or starts make a counter; anything else is a gauge. |
| `Reading`, `Entered On`, `Entered By` | Reading, its date and time, "MaintainX: name" | `Entered On` is read month-first or day-first as chosen. A counter reading lower than an earlier one is rejected; future dates are rejected. |

| Work order with `Status` Done | Asset history entry, at `Completed on` | Any other status is rejected (raise open work in Gasket). The asset is matched by `Asset ID` (a MaintainX asset in this move-in or already moved in), else by exact `Asset` name; a row with neither is rejected. History never raises work, moves a schedule or enters review. |
| `Work Type` | Preventive, corrective or other | Preventive stays preventive; Reactive or Corrective is corrective; anything else is other. |
| `Categories` | Failure mode code | The first category that equals an active failure mode's key, label or import name, ignoring case; otherwise the work moves in unclassified and the dry run lists it for attention. |
| `Completed by`, `Assigned to`, `Categories`, `Recurrence` | "MaintainX: name", kept as text | Source people never get Gasket access. |
| `Total Parts Cost`, `Total Time Cost`, `Additional Costs` | Parts, labor and other cost in whole cents | Dollars with at most two decimals (`$` and thousands commas allowed); blank is not recorded; anything else is rejected. |

The first row for a MaintainX `ID` wins; a later row with the same ID is rejected as a duplicate. A work order already moved in by an earlier date range is recognised by its ID and left unchanged.

## Dry run, apply and undo

*More → Move in from MaintainX* takes the files and shows a dry run: what would be created, every rejected row with its reason, what needs attention and what is not carried. Nothing is written. **Apply** writes exactly that dry run; if the files change, the dry run must be repeated. Applying the same files again returns the same journal entry and adds nothing.

The journal lists every move-in. **Undo** removes everything that move-in created, only while nothing in Gasket has built on it: a work order, schedule, sighting, edit, native reading or part movement on a moved-in record blocks undo and is named, and so does work history a later move-in (another date range) added to its assets. After an undo, applying again is a new journal entry.

## Not carried

Asset hierarchy, teams, vendors, depreciation, attachments, procedures, PM schedules, open work orders, procedure answers, time entries and IoT meter summaries. For assets, the preview maps custom columns to existing Gasket fields by unique exact label or by explicit selection. Unmapped custom columns are kept only in the retained source file. Write checklists and schedules in Gasket, count the shelves after moving in, and keep MaintainX read-only until a lead has run one full preventive cycle in Gasket.

## Fiix asset register

In Fiix v5, open **Assets → Equipment**, select the equipment you want, and choose **Export**. Upload the downloaded CSV as-is under **More → Move in from Fiix** in Gasket. Enter a default location if the export has blank locations, preview the rows, and choose **Apply accepted rows**. An owner or maintenance lead can continue or cancel a partial import from the Fiix journal, or undo a completed import until later Gasket records depend on it. A repeat of the same reviewed file adds no assets. [Fiix export instructions](https://helpdesk.fiixsoftware.com/hc/en-us/articles/5499960764052-Export-and-save-backup-data) · [Fiix CSV example](https://helpdesk.fiixsoftware.com/hc/en-us/articles/212108466-Updating-asset-data)

`Code` becomes the Gasket tag and `Name` becomes the asset name. Gasket also accepts `Asset Code` and `Asset Name`. It carries location, category and serial number when present. Description, make, model, source status and purchasing dates go into notes. Verify the equipment's current state in Gasket before scheduling work. Duplicate codes, conflicts, invalid rows and populated columns without a Gasket destination appear in the preview. Open the filename in the private journal to see the review, the SHA-256 checksum and a download of the original CSV. [Fiix equipment fields](https://helpdesk.fiixsoftware.com/hc/en-us/articles/45300093390356-Equipment-details-and-fillable-fields-summary)

The plain `Location` column becomes location text. If the CSV carries parent codes, Gasket places equipment under the referenced asset. It accepts `Parent Code`, `Parent Asset Code`, `Parent` or a `Location Code` that matches an asset tag. A child with a blank location inherits its parent's location. Gasket rejects explicit missing parents, cycles and invalid levels. It defaults to machines or components and accepts an optional `Level` column for building, line, machine or component. Source site, vendor and customer links remain in the original file unless a matching Gasket custom field receives the value. Work, schedules, stock and attachments require separate migration. [Fiix hierarchy format](https://helpdesk.fiixsoftware.com/hc/en-us/articles/211460246-Import-asset-child-and-grandchild-assets)

## Generic spreadsheets

**Move in → Import a spreadsheet** publishes CSV, XLS and XLSX templates for assets, parts, locations, preventive schedules and open or completed work. Choose the record type for a single-sheet file. Multi-sheet workbooks use the sheet names `assets`, `parts`, `locations`, `pms` and `work`. Import register records before PMs that reference them; PMs use existing checklists. Source IDs are stable text identifiers. A duplicate ID is rejected rather than merged into a second native record.

Preview writes nothing. It shows accepted native values, rejected rows and retained historical people. Correct the file or expand **Source mapping** to select existing assets, assignees, teams and custom fields, then review again. Applying is bound to that reviewed fingerprint. The journal saves large imports in bounded batches; **Continue import** resumes its checkpoint. **Reconcile rows** pages through every current native record together with its exact retained source row. Repeating an apply adds no duplicate work. An unchanged import can be undone; edits or subsequent dependent records refuse removal.

- Open work uses `open` or `in_progress`; completed, closed or done rows become historical work. Open work requires a creation time, due date, current assignable person when named, and current team membership. Unknown people must be mapped before open work is accepted. Historical people and team names remain source text and create no accounts or grants.
- ISO dates, ISO timestamps and slash dates are accepted. Choose month-first or day-first for slash dates. Dates without an offset use the site's clock; offset-bearing timestamps are converted to it. Native history timestamps have minute precision; the exact original cell remains in the reconciliation. Excel date cells are decoded explicitly. Invalid dates and spreadsheet formulas are refused.
- Text identifiers and displayed numeric codes retain leading zeros. Parts require their explicit unit, including US or SI units; no conversion is inferred. Quantities allow three decimal places. Costs are USD cents, with blank costs retained as unknown.
- Existing asset, part and location fields use ASSET-009 validation and category rules. Exact, unique column-name matches are selected automatically; source mapping can select another column. Open work fields use their current names, optionally prefixed with `Custom: `. Required fields and invalid choices are refused. Historical work retains typed custom values with its history details. Unmapped columns remain in the retained source row.
- Locations require a named enabled authenticated portal. Public portals are refused. PMs use the ordinary calendar and crew validators and an explicit `Active` value of yes or no. Importing a schedule does not generate work. Historical consumption is retained as source text: it never issues stock, creates work, or sends a notification.

Original spreadsheets remain in the import kit's private journal. The import, templates and reconciliation require current move-in permission at every door. No delivery provider is used.

## UpKeep asset register

In UpKeep, go to **Import/Export → Asset → Export Current Assets** and download the CSV. Include parent assets and leave the column names intact. In Gasket, sign in as an owner or maintenance lead and open **More → Move in → Move in from UpKeep**. Upload the CSV, review the accepted and rejected rows, then choose **Apply accepted rows**. The **Spreadsheet journal** shows progress and lets you reconcile the original values or undo an unchanged import. Applying the same file again returns its existing job. [UpKeep asset fields](https://help.onupkeep.com/en/articles/4723801-how-to-import-or-update-assets)

The asset ID identifies each record. The barcode becomes its tag, with `UK-` plus the asset ID as the fallback. Parents are matched by Asset ID or by an unambiguous Parent Asset Name when no parent ID is supplied. Gasket requires a location and reports duplicate IDs, conflicting tags and invalid dates or parent links by CSV record number. Purchase, service and warranty dates use month-first or ISO format.

Preview lists the file's SHA-256 and the populated columns kept only in private reconciliation. These can include source assignments, part associations, prices, depreciation, and check-in and check-out instructions. Status stays in asset notes for a lead to review. The importer retains the exact CSV and reviewed row issues in the journal. Custom columns can be mapped to existing Gasket asset fields.

To correct rejected rows, fix the CSV and preview it again. Unchanged imported IDs are reported and left in place. Changed rows for already imported IDs are rejected and can be reviewed on the existing assets. This asset export covers the register. Work orders, PMs, meters, parts and original attachments require separate migration.

## UpKeep exports

In **More → Move in → Upload UpKeep exports**, choose Assets, Open and completed work orders, or Calendar PM schedules. Upload one CSV or one single-sheet XLSX per preview. Export the assets first and keep the UpKeep ID columns in the files. Keep IDs and barcodes as text in Excel to preserve leading zeros. Choose the slash date order used in your UpKeep account.

| Export | Columns to include |
| --- | --- |
| Assets | `Asset ID`, `Name` and `Location Name`. `Barcode` becomes the Gasket tag, with `UK-` plus the Asset ID as a fallback. Serial number, model, category and description are carried when present. Put parents before their children or map a parent to an existing Gasket asset. Assets default to Machine, or Component below a machine or component. An optional Asset Level column selects Building, Line, Machine or Component. |
| Work orders | `Work Order ID`, `Work Order Title`, `Work Order Status` and `Asset ID` or `Asset Name`. Open work can use a location name when no asset is specified. Open, In Progress and On Hold need a due date and a created or start date. Map On Hold or its custom sub-status to an existing Gasket waiting status. Complete needs a completion date and an asset. Separate completion date and time columns are combined in the site's clock. Parts, labor and additional USD costs appear in asset history for completed work. Open-work cost columns are retained in reconciliation. |
| PM schedules | `Schedule ID`, `Work Order Name` or `PM Name`, `Schedule Type`, asset or location, `Next Due Date` or `Starts on Date`, and a day, week, month or year interval. Fixed month and year schedules keep their chosen day, using the last day in shorter months. Without an exported next due date, Gasket starts on the first matching day on or after the exported start date. Map source checklists to an existing Gasket checklist. For location-only schedules that carry an ID, enter the corresponding Gasket location in the preview. For rows with no checklist reference, select a default checklist. Every imported schedule stays paused regardless of the source's pause or first-work-order setting. |

The preview lists unresolved links and rejected rows before you apply. Use **Source mapping** to match an asset, assignee, team or PM checklist to an existing Gasket record. The preview counts populated columns kept only in the journal, such as closeout notes, open-work costs and separate due times. Review the mapping again before applying. The spreadsheet journal's **Reconcile rows** shows the source ID, original cells, and current Gasket values for each imported row. UpKeep and template spreadsheets have independent source IDs. Replaying a reviewed import adds no duplicate records. A later export shows IDs already imported and flags rows whose source values changed.

The preview rejects unresolved or invalid parents, unresolved file IDs, unsupported work statuses, and PMs with meter triggers, multiple weekdays, end dates or inactive periods. A fixed month or year schedule can use one day of the month. Imported schedules use Gasket’s site calendar and lead time. Source alert times, lead time, and other columns without a native mapping stay in the journal. API extraction, attachment binaries, and the other UpKeep record classes are outside this file import.

UpKeep publishes the source field names for these exports. [Assets](https://help.onupkeep.com/en/articles/4723801-how-to-import-or-update-assets) · [Work order export](https://help.onupkeep.com/en/articles/9736598-how-to-export-work-orders) · [Work history fields](https://help.onupkeep.com/en/articles/1746947-how-to-import-or-update-work-orders-and-work-order-history) · [PM schedules](https://help.onupkeep.com/en/articles/10128490-how-to-import-or-update-preventive-maintenance)

## Gasket register downloads

**Download register CSV** provides a current report with the selected rows,
ID, tag, name, category and custom field values. The spreadsheet importer
requires a **Source ID** column and an asset location, a part unit or an
authenticated location portal, depending on the template. It creates new
native IDs. To move current values into a template, define the active custom
fields in the destination and map their columns in the preview. Unit or archive
suffixes are part of the report headers. Clear em dashes used for missing
values and review any leading apostrophes added for spreadsheet safety.

CSV omits field definitions, value history and the other maintenance records
and attachments that belong to an installation. Archived values stay in the
report and the installation archive. Use [local backup and restore](RUN-LOCALLY.md#back-up-and-restore-this-installation)
to preserve domain record IDs, definitions, history and attachments together.
