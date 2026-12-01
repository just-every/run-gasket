# Gasket

<img src="public/brand/mark.svg" alt="" width="72" height="72">

Gasket is free, open source maintenance management (CMMS) for US maintenance teams: an asset register, preventive schedules by calendar or meter, assigned work orders, the technician's inspection, readings, parts and downtime, a supervisor's review, and the overdue and downtime picture that follows. It runs on one Cloudflare Worker with D1, and the owner keeps every record. [CONTRACT.md](CONTRACT.md) sets out the full product it is being built toward (QR requests, automatic PMs, an offline technician app, multi-site parts and purchasing, cost and downtime reporting).

- [CONTRACT.md](CONTRACT.md): the product contract, what is built today and what is next.
- [ACCEPTANCE.md](ACCEPTANCE.md): the test that proves each clause.
- [API.md](API.md): the JSON API people's screens and agents share.
- [IMPORT.md](IMPORT.md): moving in from MaintainX.
- Source code: [just-every/run-gasket](https://github.com/just-every/run-gasket).
- Website: [run-gasket.com](https://run-gasket.com).

Gasket records what people did. It never certifies equipment as safe or compliant; physical checks still need a qualified person.

MIT licensed. Built on [Run Edit Run](https://runeditrun.com) Base.

## Run it locally

Two lines, the same as [run-gasket.com/run](https://run-gasket.com/run). Install `rer` (it brings its own Node when you have no Node 22 or later and changes no shell settings; if its last line puts `rer` on your PATH, run that line first):

```sh
curl -fsSL https://runeditrun.com/install.sh | sh
```

Then start Gasket: `rer` clones it, installs everything, makes you the owner and prints a link that opens Gasket signed in.

```sh
rer dev just-every/run-gasket
```

Already have Node 22 or later? `npx -y @runeditrun/rer dev just-every/run-gasket` does both steps in one line. To start it again later, run `cd run-gasket && rer dev`.
If you already cloned this repository, run `rer dev` in that checkout. It
installs pinned dependencies, prepares a local owner on a free port and
prints `RER_READY` and a private sign-in link. The checkout is ready to run.
If either pinned runtime download fails, see
[Recover pinned runtime downloads](RUN-LOCALLY.md#recover-pinned-runtime-downloads). To install for a real owner, run the
verbs yourself:

```sh
rer install
rer setup --owner-email you@example.com
rer dev
```

Commands that run project work select the exact Node version declared by the
project. See [RUN-LOCALLY.md](RUN-LOCALLY.md) for the runtime selection and
recovery options.

After `RER_READY`, `dev` prints `RER_SIGNED_IN EMAIL` and `RER_OPEN URL`.
Open that URL on this computer: the app opens signed in as the owner and
finishes first-run setup at `/setup`. Treat the line as a credential.
On a fresh installation, the workspace then opens **Set up your site** at
`/app/site`. Save the site name and IANA time zone to open the asset register.
`dev --as PERSONA` starts as a persona or signed out; legacy `dev --login`
uses the same automatic sign-in. Until first-run
completion is stored durably, app routes send the signed-in owner to `/setup`;
signed-out visitors sign in and return there. Once complete, `/setup` opens the
app or settings. Local mail is suppressed; no external email is sent.

The saved local port is used; a first setup saves the first free port from 8787. Explicit ports are decimal
integers from 1 through 65535 and must be free; a busy requested port fails
instead of silently moving. Only `127.0.0.1`, `localhost` and `::1` are allowed.
Dev applies the selected host and port to both the listener and runtime bindings;
readiness is bounded and failure stops the owned processes.

Missing non-interactive setup answers exit 3 and name the manifest fields.
Read `rer-setup.json` and pass a private, mode-0600 JSON object keyed by those
names using `rer setup --answers PATH --non-interactive`,
for example `{"OWNER_EMAIL":"owner@example.com"}`. Secret values stay in
private inputs and never go in command arguments. A setup rerun with the saved
owner and origin preserves existing owner/data and exact private settings.
Conflicting saved identity or origin reports an actionable recovery path.
Review reset's exact removal inventory before confirmation; export domain data
first if it should be restored, and import only into an empty destination.

Queue waits report immediately with a reason and numeric one-based position,
then refresh about every 15 seconds while waiting. Package mode has no queue status command; a waiting command reports its live position.

Use the setup prompt instead of `--owner-email` when entering the real owner
mailbox. Open the `RER_OPEN` URL printed by `dev` on this computer; the app opens
signed in as the owner. No external email is sent. `dev` serves
live editing with HMR and stays in the foreground on its first invocation; a
compatible repeated invocation reuses the server and exits. Stop `dev` with
`rer dev --stop` or Ctrl-C, and stop `preview` with
`rer preview --stop` before build or verification.

```sh
rer verify
rer reset --yes
rer export --output exports/installation.rer
rer import --input exports/installation.rer --yes
rer deploy
rer describe
```

`verify` ends by loading each public page of the production build in Chromium to
prove its sections hydrate as separate units (`src/base/hydration/README.md`); run
`pnpm exec playwright install chromium` once on a new machine.
For a focused adaptation check, run `rer build`, `pnpm run typecheck` and
the journey for the changed surface. The [Juniper Legal example](examples/juniper-legal/README.md#verify-the-example)
has a standalone journey. Full `rer verify` also runs the foundation, flow,
request and stock suites. Fresh database fixtures can take several minutes
per suite.

Reset is destructive local cleanup. Import requires an empty destination and
explicit confirmation. Use `rer describe` to inspect the
checkout's actual commands and flags. The maintained pins are Node 22.20.0 and
pnpm 10.12.4. Read `RUN-LOCALLY.md` for data custody, deploy requirements and
remote-transfer support.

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
