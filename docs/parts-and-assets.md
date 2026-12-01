# Parts and assets

## Parts that match the shelf

On **Parts**, a lead adds each part with its part number, name, unit (each, L, m, kg…), minimum on hand and shelf location. A part below its minimum is marked **Below minimum** and appears on the board.

On a part's page:

- **Receive stock** adds what arrived, with a note of the supplier, docket or reason, and what it cost: the unit price (blank uses the part's **Vendor price**), freight and sales tax. Gasket values stock at moving-average cost: work takes parts at the average when they are issued, a return credits what that work paid, and a new vendor price never changes stock already on the shelf or work already done.
- **Stock value** on the Parts page totals the shelf; **Download reconciliation** gives each part's opening, received, issued, returned, counted and closing quantity and value for the dates you choose.
- **Cycle counts** plan a blind count of a shelf location for one person: their count sheet never shows what Gasket expects. Each difference needs a reason (lost, damaged or found) and is valued at the average cost; anything worth at least the site's approval amount waits for a lead or the owner who did not count it. Issues made while the shelf is counted are kept, not undone.
- **Stores** in the menu (leads, supervisors and the owner) shows, for the days you choose, which parts ran out and which movement emptied the shelf, parts used by asset and work order at what they cost, slow and dead stock, stock turns and how often counts found exactly what Gasket expected. **Download source movements** lists every movement behind those numbers, marking stock moved in from MaintainX.
- **Record a physical count** enters what is actually on the shelf. Gasket records the exact difference as its own movement, so the history is never rewritten.
- **Movements** lists every opening, receipt, issue, return and count, with its work order and who made it.

On-hand stock never goes below zero.

## Reservations, kits and substitutes

A lead or owner can set stock aside for a work order before it starts. On the work order, **Reserve part** reserves one part, and **Reserve kit** reserves every part of a repair kit at once. Each part then shows what is **Reserved** for work and what is **Available** to anyone else; nothing leaves the shelf until it is issued. A reservation is refused when there is not enough available, so two jobs can never both count on the last unit, and issuing to one job never takes parts reserved for another.

The work order's **Pick list** shows the quantity still needed from each receipt source, with its bin and any lot or serial. Choose that source under **Issue part** when taking controlled stock. Remaining quantities without an assigned source appear on a separate row.

Under **Repair kits** on **Parts**, a lead makes a kit from up to four parts and quantities. On a part's page, **Approved substitutes** lets a lead approve another part that may fill in for it; when reserving, choose **Instead of** or **Use a substitute** to take the approved part. Unapproved substitutes are refused.

A reservation ends when a lead releases it with a reason, or when its work order is cancelled, merged into another or approved and closed. Each part's **Reservations** card keeps every reservation with how and why it ended.

## The asset register

A lead registers each asset on **Assets** and keeps its details up to date under **Change details**; the earlier values stay in its history. **Retire asset** takes it out of service for good while keeping its history; close or cancel its open work first.

### Meters

Each asset can have meters: a **counter** that never goes down (run hours, miles, cycles), a **gauge** for a measured value (a temperature, a pressure), or a **condition** of good, fair or poor. Maintainers record readings on work orders, and counter meters can drive schedules.

### Buildings, lines, machines and components

Every entry in the register is a building, a line, a machine or a component. When you register one, choose its **Level** and what it sits **Under** (or the site itself). A building holds lines, a line holds machines and a machine holds components; a component can hold smaller components. On an asset's page, **Hierarchy** shows where it sits, what is directly below it and, for everything below it, the open work, the downtime (an outage two of them share counts once) and the cost moved in from MaintainX. A lead moves an asset with **Move with everything below**; its work and history stay with it, and the move shows in the history of the asset and both parents.

### Bill of materials

On an asset's page, a lead keeps its **Bill of materials**: the parts a repair needs and how many, the serial numbers each line fits (leave the range empty for any serial), approved alternates for a line with the serials each fits, and the tools the work needs. **Save new revision** keeps the earlier revisions listed. Every work order on the asset shows the current revision with the stock available for each part and alternate, marks what is out of stock and what does not fit this asset's serial, and reserving refuses a part or alternate that does not fit.

### Sightings

To reconcile the register with the floor, record a sighting on the asset's page: found at its recorded location, found somewhere else, or not found. The asset list shows the last sighting of each.

Next: [People, access and agents](people-and-agents.md).

## Custom register fields

Owners and maintenance leads define fields under **Custom fields** in Settings. Choose the record type, scope and typed validation. Asset and part register forms accept the applicable values; their detail pages and signed-in scan labels show the values, an edit disclosure and actor-stamped history. Location records open from the location register on the field Settings page. Part category changes validate newly required values in the same operation.

The asset register filters by a field value and downloads the selected register as CSV. Part and location CSV downloads also include custom values and archived fields. Renaming keeps values; archiving a definition keeps both values and history. Moving a record out of a field's category also keeps its old values archived. Native technician-app coverage requires FIELD-001, and additional sites require ADMIN-002.
