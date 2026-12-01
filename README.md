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

## Verify changes

Run `rer verify` for the full local suite. For the foundation checks, run
`GASKET_VERIFY_SHARD=foundation rer verify`. See
[Verify workflow](VERIFY-WORKFLOW.md) for the suite and how to run focused
product tests.

## Adapt it to a business

Start with [Gasket's adaptation guide](ONBOARDING.md#adapt-gasket-to-a-business)
for the installed brand, custom register fields, customer request wording and
workflow settings. [Fernleaf Field Services](examples/fernleaf-field-services/)
is a complete local example for a Portland landscaping company.

## Gasket and its foundation

Gasket is the maintenance edition of Run Edit Run Base. It includes the
maintenance workspace and its API, owner/operator authentication, D1 storage,
and a scheduled Worker. [The product contract](CONTRACT.md) describes feature
coverage and outstanding work.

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
