# Gasket

<img src="public/brand/mark.svg" alt="" width="72" height="72">

Gasket is free, open source maintenance management (CMMS) for US maintenance teams: an asset register, preventive schedules by calendar or meter, assigned work orders, the technician's inspection, readings, parts and downtime, a supervisor's review, and the overdue and downtime picture that follows. It runs on one Cloudflare Worker with D1, and the owner keeps every record. [CONTRACT.md](CONTRACT.md) sets out the full product it is being built toward (QR requests, automatic PMs, an offline technician app, multi-site parts and purchasing, cost and downtime reporting).

- [CONTRACT.md](CONTRACT.md): the product contract, what is built today and what is next.
- [ACCEPTANCE.md](ACCEPTANCE.md): the test that proves each clause.
- [API.md](API.md): the JSON API people's screens and agents share.
- [IMPORT.md](IMPORT.md): moving in from MaintainX, UpKeep or a spreadsheet.
- [OPC UA temperature gateway](docs/opcua-gateway.md): connect a read-only temperature tag to an asset meter and PM threshold.
- Source code: [just-every/run-gasket](https://github.com/just-every/run-gasket).
- Website: [run-gasket.com](https://run-gasket.com).

Gasket records what people did. It never certifies equipment as safe or compliant; physical checks still need a qualified person.

MIT licensed. Built on [Run Edit Run](https://runeditrun.com) Base.

## Run it locally

From an existing Gasket checkout, install the RER launcher if it is missing.
With Node 22 or later, install the launcher through npm.

```sh
npx -y @runeditrun/rer cli install
export PATH="$HOME/.local/bin:$PATH"
```

Without Node, use `curl -fsSL https://runeditrun.com/install.sh | sh` and
make the same PATH update. Start Gasket from the checkout root.

```sh
rer dev
```

This checkout is ready to run. `rer dev` installs locked dependencies, prepares
a local owner on first launch, and starts the app. Open the private `RER_OPEN`
link on the computer running the app. If `/setup` opens, confirm the owner
account and choose **Finish setup**. `RER_READY` identifies the app and `RER_SITE` identifies the
separate Gasket product site. Local development sends no external email.

To clone and start Gasket in one step from outside a checkout, use
`rer dev just-every/run-gasket`. To reopen an existing instance, run `rer dev`
from its checkout root. Stop it with `rer dev --stop` before running checks.

The project pins Node 22.20.0 and pnpm 10.12.4. If automatic downloads fail,
the [runtime download fallback](RUN-LOCALLY.md#when-runtime-downloads-fail)
shows how to retry with the same versions. If setup fails just after the owner
is claimed in a Linux container, see the [process cleanup workaround](RUN-LOCALLY.md#when-local-setup-cannot-stop-its-temporary-processes).
[Run it locally](RUN-LOCALLY.md) also covers owners, ports, sign-in, storage and
backups.

For company setup, include `company.name` and optionally `company.timeZone`
in the private answers file. The answers initialize the first maintenance
site and record its creation in the audit trail. After owner claim, the
installed homepage can publish approved `company.email`, `company.phone`
or `company.website` as equipment reporting contacts. Confirm the owner
at `/setup` to open Work. Set up the site manually when no company name is
supplied. Re-running setup preserves the existing site.

## Verify changes

Stop managed dev and preview servers before running `rer verify`. Use
`GASKET_VERIFY_SHARD=foundation rer verify` for the Worker, typecheck, sign-in,
site and agent door checks. For a focused product journey, build with
`rer build` and run the relevant file under `tests/gasket/`. Browser journeys
use Chromium through Playwright.

## Adapt it to a business
For a focused adaptation check, run `rer build`, `pnpm run typecheck` and
the journey for the changed surface. The [Juniper Legal example](examples/juniper-legal/README.md#verify-the-example)
has a standalone journey. Full `rer verify` also runs the foundation, flow,
request and stock suites. Fresh database fixtures can take several minutes
per suite.

Start with [Gasket's adaptation guide](ONBOARDING.md#adapt-gasket-to-a-business)
for the installed brand, custom register fields, customer request wording and
workflow settings. [Fernleaf Field Services](examples/fernleaf-field-services/)
is a complete local example for a Portland landscaping company.

## Source and runtime

Gasket ships its asset register, work orders, intake and scheduler on Hono,
TanStack Start, Vite, React, Cloudflare and D1. Setup creates the local owner.
See [CONTRACT.md](CONTRACT.md) for the scope of each product capability.

## Adapt Gasket to your business

Start with the [Juniper Legal example](examples/juniper-legal/README.md). It
uses a separate checkout and demonstrates how to brand the installed app,
register a searchable and exportable field, and preview a workflow rule.

- **Brand the installed app.** Edit `src/branding.json` before launching the
  edition. `name` and `primaryColor` apply to the installed Lobby, sign-in,
  setup and workspace. Optional `copy.workTitle` changes the Work destination
  and page heading. `copy.assetsDescription` changes the Assets introduction.
  Setup preserves the copy when saving name and colour. The public run site
  and installer artwork have their own source files.
- **Add register data.** Create a field at **Custom fields**
  (`/app/settings/fields`). Asset values go through the create and detail
  forms, the register list, its filter and the CSV download. The
  [custom field API](API.md#register-custom-fields) documents field IDs,
  typed values, estate search and export permissions.
- **Change a workflow.** Open **Automation rules** (`/app/settings/rules`).
  Publish a paused revision, create a matching sample record to preview, and
  enable the rule with a reason. The [rules API](API.md#site-automation-rules) lists the
  triggers, inputs and effects.

Private HTTP routes and Start functions must authorize native sessions inside
every server function, including direct transport calls. Route guards alone are
insufficient. Keep server-only modules and secrets out of client bundles.
Unknown documents and missing assets return real 404s. Keep Queue/Cron handlers
and named Worker exports in `src/server.ts`; the dispatcher only selects HTTP
ownership.

The edition has two homepages. An installed instance's `/` is the Lobby, served
by `src/server.ts` from `src/base/lobby.ts` with `GET /setup/state`: Sign in, or
Finish setup until the owner confirms first-run setup. `src/identity.ts` holds
its edition identity (the name from `src/branding.json`, its purpose, tagline,
sign-in route and run site origin). The run site (`src/site/pages.tsx`, every Run
page string in `src/site/run.json`, the domain in `deploy-site.json`) is a small
homepage whose action is Run <name>, `/run` and a not-found page:
`rer build --site` writes it to `dist/site`, `rer dev` serves it as `RER_SITE`,
and `rer deploy --site` publishes it (`--dry-run` prints the plan). Replace the
homepage with the product's own when it has one; see `HOMEPAGE-VARIANTS.md`.

The edition owns `rer-setup.json`, application branding and its installer
adapter. Keep one setup manifest and declare actual answers, defaults, managed
secrets, migrations, build targets, health checks and owner behavior there and
in the adapter. Setup must preserve existing local owner/data and exact private
settings on reruns. Never create a second owner or rotate secrets implicitly.

Local durable data lives in `.wrangler/state`; private settings default to
`.dev.vars` with mode 0600. Local export/import covers declared supported
resources and excludes owner/auth, private settings and transient
runtime state. Every first-party seed verifies local export/import/export
equivalence across its supported resources. Preserve applied migration history
and require forward migrations for schema changes. Remote transfer is supported
only when the adapter covers all required resources.

`deploy --dry-run` builds and validates locally without provider requests. Real
deployment uses the owner-account procedure and requires its private account
credentials, declared migrations and a real verified mail configuration. Local
verification does not establish hosted acceptance, remote health or mail
delivery. See `OPERATIONS.md`, `ONBOARDING.md`, `SEED-COMMAND-CONTRACT.md` and
`RUN-LOCALLY.md` for the implemented requirements.
