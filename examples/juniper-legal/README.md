# Juniper Legal office operations

Juniper Legal is a fictional 25-lawyer employment-law firm in Toronto. Its
office manager tracks meeting-room AV, printers and other office equipment.
A failed video bar can delay a tribunal appearance, so the facilities queue
promotes normal-priority work on hearing equipment.

## Start a separate local installation

From a Gasket checkout, create a worktree and copy the example branding into
its edition config. Use a fresh worktree so the demo has its own owner and data.

```sh
git worktree add --detach ../gasket-juniper HEAD
cd ../gasket-juniper
cp examples/juniper-legal/branding.json src/branding.json
rer dev
```

If pinned tool downloads or setup cleanup fail in a Linux development
container, follow [local recovery](../../RUN-LOCALLY.md#recover-pinned-runtime-downloads).
Use the private `RER_OPEN` link locally to open the owner workspace. The name
appears on the Lobby, setup, sign-in and workspace. The installed controls use
evergreen, the Work destination is **Office work**, and the **Assets** page
explains what equipment belongs there.

## Configure the Toronto office

Use the signed-in owner. [office.json](office.json) records the sample values,
and the [API reference](../../API.md) describes the same read and write actions
for agents.

1. The fresh workspace opens **Set up your site** (`/app/site`). Set the name
   to **Juniper Legal · Toronto**, select `America/Toronto` and save.
2. At **Custom fields** (`/app/settings/fields`), create a required **Asset**
   field named **Service area**. Select **Current site** scope and **Single choice**.
   Enter `Virtual hearings,Client meetings,Office operations`.
3. Under **Assets** (`/app/assets`), register **Hearing Room A video bar**
   (`AV-01`) with **Virtual hearings** and **Copy room scanner** (`PRINT-01`)
   with **Office operations**. Include their locations and categories from
   [office.json](office.json). The saved values appear below the asset names.
4. Expand **Filter custom fields**, select **Service area**, enter
   **Virtual hearings** and apply the filter. The video bar should be the only
   result. **Download register CSV** carries the same filter and a **Service
   area** column. Agents can also use
   `GET /api/gasket/search?kind=asset&field=FIELD_ID&value=Virtual%20hearings`.
   Read the generated field ID from `GET /api/gasket/custom-fields`.
5. At **Automation rules** (`/app/settings/rules`), create **Prioritise hearing
   equipment work** with **Work created** as the trigger and order
   priority `10`. Add **Priority** equals `normal` and **Service area** equals
   `Virtual hearings`. Add **Set priority** with value `high` and enter the
   reason from [office.json](office.json). Publish the paused revision. From
   the video bar's asset detail, raise a normal-priority work order to give
   the preview an event. Preview it and enable the rule with a reason.
6. Raise new normal-priority work for the video bar and the scanner. Check that
   the video bar order is high and the scanner order is normal. The work from
   before activation stays normal. Emergency work keeps its priority.

Use synthetic equipment descriptions in this example. The warranty and repair
records belong to the office's facilities operation. Keep client identities and
matter details in the firm's matter system.

## Verify the example

Stop dev with `rer dev --stop` or Ctrl-C if it is in the foreground. Then run
the following from the example worktree root with the pinned Node and pnpm on
PATH. The test starts the built Worker against a disposable local database.

```sh
rer build
node examples/juniper-legal/verify.mjs
```
