# Adapt and install Gasket

## Adapt Gasket to a business

Launch as the owner with [`rer dev`](README.md#run-it-locally). Work in a fresh
local checkout when trying an example. The sample values and click path for a
40-person landscaping company are in
[Fernleaf Field Services](examples/fernleaf-field-services/).

| Change | Where to make it | What to check |
| --- | --- | --- |
| Installed name and accent | Edit `src/branding.json` before `rer dev`, or supply `APP_NAME` and `PRIMARY_COLOR` to explicit first-time `rer setup`. Use a six-digit hex colour. | Check the Lobby at `/`, `/signin`, the signed-in workspace and any request form. The app uses the existing mark in `public/brand/mark.svg`. |
| Customer request wording | Under the sidebar’s **Request portals** (`/app/request-portals`), name the portal for the task a customer is there to do. Each portal can have its own question labels under **Site request fields**. | Check the heading, location label and any extra questions using the published request link. A public form requires explicit consent and a published target. |
| Asset information | Under the sidebar’s **Custom fields** (`/app/settings/fields`), define an asset field and choose its type and scope. Values are saved on ordinary asset creation or editing. | In **Assets**, use **Filter custom fields** and select the field. Leave **Value** blank to display a column for every asset, or enter an exact value to filter it. For multiple choices, enter one option. For a yes-or-no field, enter **Yes** or **No**. **Download register CSV** carries the filter and includes field columns. |
| Overdue reminders and escalation | Under the sidebar’s **Notices** (`/app/notices#rule`), approve a **Chase rule** revision as an owner or maintenance lead. | Check the saved revision and wording on Notices. The rule uses calendar days at the site's time zone and creates in-app notices during scheduled processing. |

Set the site label and time zone under the sidebar’s **Site** (`/app/site`).
The site label is stored with operational settings, separately from the
installation name. The installed app address is `RER_READY`. The `RER_SITE`
address is the separate Gasket product website, whose homepage content lives
under `src/site/`.

For JSON automation, use the signed-in JSON doors in [API.md](API.md).
`customfield.save` returns the field ID used by `asset.create` and
`GET /api/gasket/search?kind=asset`. Provide the latter with `field` and
`value` query parameters for exact matches. `chase.rule` approves a
revision and `GET /api/gasket/chase-rule` reads the effective policy.
Use the app screens or authenticated API for these changes so validation,
access control and history apply.

## Owner setup and data move-in

Follow [Run it locally](RUN-LOCALLY.md) to install with the owner's mailbox.
Inside the checkout, `rer setup` runs the declared Gasket setup lifecycle.
[Seed command contract](SEED-COMMAND-CONTRACT.md) describes the flags, effects
and exit codes.

For a spreadsheet or supported CMMS export, open **More → Move in**
(`/app/move-in`) as the destination owner, preview the plan, then approve the
exact plan and reconcile the result. See [Moving in to Gasket](IMPORT.md) for supported exports and
[Gasket register downloads](IMPORT.md#gasket-register-downloads) for CSV
transfer limits.
Installation archives use `rer import` and the [local recovery
procedure](RUN-LOCALLY.md#back-up-and-restore-this-installation).

## Edition-owned inputs

The Gasket edition owns:

- `rer-setup.json`, the single source of setup fields, groups, defaults,
  managed secrets and ordered setup steps;
- `scripts/installer/local.mjs`, the declarative adapter for actual build,
  migration, start, health, owner, sign-in, deployment and portability behavior;
- `scripts/installer/ui/seed.mjs` and its background artwork, which describe
  the product presentation for setup surfaces;
- `src/branding.json`, which stores the installed app's name, primary colour
  and optional workspace wording.

The manifest declares the application name and colour, owner email,
managed secrets, mail and optional identity-provider inputs. The local CLI
requires the owner email and accepts it at the prompt or through
`--owner-email`. Managed secrets
are kept private. The branding hook writes application values before the real
build and preserves the optional `copy` object. See the
[adaptation guide](README.md#adapt-gasket-to-your-business) for the supported
copy fields and their surfaces. The owner-claim step uses the declared owner
and setup-token fields.
Keep setup defaults factual and do not infer owner identity or credentials.

The adapter exports `install` and `commandAdapter`. The command adapter points
to the same root manifest and declares the real internal targets: build,
migrations, Vite development, production preview, verification, owner-account
deployment and local portability. Keep internal targets distinct from public
RER aliases to avoid recursive calls.

## Lifecycle and safety

RER validates answers before effects. Setup preserves an existing owner, data
and exact private settings on reruns; it does not create a second owner or
rotate secrets. It performs the real build and local migrations, prepares the
first owner through operator-auth.
The temporary local Worker stops before setup exits. Local tooling proves
installation ownership using the session secret, without sending mail.
Development and demo mail is silently suppressed.

The shared adapter lifecycle captures declared child commands, redacts
credential values from output and private logs, stops owned descendants on
failure or cancellation, and restores private settings after build. Adapter
hooks must use the shared command store for child work, report the actual
health endpoint, and preserve process cleanup. Never pass secrets as command
arguments, print generated values, or add sample providers or mock runtime
fallbacks.

Canonical local durable data is `.wrangler/state`; private settings and
installer records remain outside source control. State selection rejects
symlinks, unsafe overlap and ambiguous prior state. Preserve unclear bytes and
require explicit recovery. The declared portability policy verifies archives and restores them
atomically into an empty destination.
Every first-party seed verifies a complete local export/import/export round
trip across supported resources. Remote transfer requires complete resource
coverage; unsupported targets fail visibly.

Preserve applied migration history. Make schema changes with forward
migrations and verify transition and recovery for existing data. The edition
owns its real resource names, migration choices, auth behavior, data policy
and deployment inputs. Keep authorization in every private server handler and
keep server-only secrets out of client bundles.

For command flags, reset inventory, transfer exclusions, account credentials,
managed foreground server lifecycle, and verification boundaries, follow
`RUN-LOCALLY.md` and `SEED-COMMAND-CONTRACT.md`. Local checks do not prove
provider delivery or hosted acceptance.
