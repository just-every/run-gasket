# Foundation operations

Run all first-party operations from the composed, runnable edition checkout
with `rer`. Without it, start with
`npx -y @runeditrun/rer dev just-every/run-gasket` (set up only:
`npx -y @runeditrun/rer setup just-every/run-gasket`; without Node:
`curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-gasket`). `rer dev` alone launches
a fresh checkout for review. The detailed flags and effects are in
`RUN-LOCALLY.md` and `SEED-COMMAND-CONTRACT.md`.

```sh
rer install
rer setup --owner-email you@example.com
rer dev
```

Use the setup prompt instead of the owner-email flag when entering the real
mailbox. Open the `RER_OPEN` URL that `dev` prints on this computer; the app
opens signed in as the owner. Local mail is suppressed; no external email is
sent. Stop `dev` with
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

Use `rer describe` to inspect the checkout's actual
capabilities. `rer check --profile first-party` validates the
declared command contract; it does not run application journeys or contact a
provider.

## Local data and recovery

Setup and development use explicit owner identity and real local migrations.
Dev and preview use the same owner and canonical `.wrangler/state`; local mail
is suppressed and nothing is captured. Treat a printed `RER_OPEN` URL as a
credential: it signs in as the owner. Private settings are
kept in `.dev.vars` with mode 0600 and are not copied into build output.

See [Back up and restore Gasket](#back-up-and-restore-gasket) for the local
archive procedure. For a seed upgrade, follow [UPGRADING.md](UPGRADING.md).

Preserve ambiguous state and applied migration history. Never place a remote
credential, owner secret or local resource ID in source. A schema change needs
a forward migration and verified transition/recovery.

## Deployment

`rer deploy --dry-run` validates the real owner-account
deployment declaration and builds locally without provider requests. Real
deployment requires privately supplied `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN`, the declared owner and session and setup secrets, and a real
verified mail sender in `deploy.json`. Follow the owner-account deploy-kit
instructions under `node_modules/@runeditrun/rer/modules/deploy-kit`; account scope,
resource ownership, migrations, receipt and health checks are defined there.
Local validation does not prove hosted acceptance, provider delivery or remote
health.

## Model runs

Agent runs (More, Agent runs) stay off until the installation has `AI_ENABLED` set to `true` and an `AI_API_KEY`. `AI_BASE_URL` names any OpenAI-compatible chat endpoint (default OpenAI's `/v1`; HTTPS only) and `AI_DEADLINE_MS` the wait before a run is recorded as uncertain (default 45000). `deploy.json` declares them for a self-owned deployment: the key is an optional secret, never a variable, and no door, export, audit entry or error returns it. A managed hosting deployment does not declare these settings yet, so runs are unavailable there. Each run is one provider call that may be billed: the grant's dollar budget is a ceiling on reserves and reported usage priced at the owner's per-million-token rates, not a reconciliation against the provider's own bill, so compare the export's cost column with the provider's usage page.

## Hosted installation package

`packaging.json` declares Gasket's Worker build, DB migrations, native sign-in and mail providers. Run `pnpm run build`, then `pnpm delivery:spec` to update the committed deployment specification. `pnpm check:deployment-spec` refuses stale source policy or build output. Package with `node scripts/delivery/base/cli.mjs package --config packaging.json --output rer-package`; the output contains the descriptor, setup manifest, dispatch-only Managed workflow and delivery artifact. Generated packages stay outside source control.

Managed hosting supplies the RER mail relay URL, sender and private credential. Assisted hosting collects the selected provider's sender and private key; Cloudflare also requires its account ID. Configure a verified sender before sending production sign-in mail. Local development continues to suppress mail.


## Back up and restore Gasket

Use a register CSV such as `/app/assets.csv` for spreadsheets or a handoff to
another system. Use the installation archive for recovery. The archive
inventories portable D1 tables, including maintenance records, stored
original attachments, custom fields, audit attribution, portal and site
settings, and member accounts.
Keep the company Git commit and private runtime configuration with the archive
in protected storage. Source branding, private settings, sessions, sign-in
tokens, connector signing keys and usable service credentials are outside the
portable backup. Gasket archives contain private business and personal data.

On the source checkout, stop the app and capture the backup. Use a new
filename for each recovery point. Keep the source checkout and data available
during the drill.

```sh
rer dev --stop
rer preview --stop
rer export --output exports/gasket-before-upgrade.rer
git rev-parse HEAD
sha256sum exports/gasket-before-upgrade.rer
```

Use a separate, clean clone of the company repository at the saved commit
(or the candidate commit when rehearsing an upgrade). From that checkout:

```sh
rer install
rer import --input /absolute/path/to/gasket-before-upgrade.rer --yes
rer setup --owner-email owner@example.com
rer dev
```

Keep the destination empty until import. Running setup or opening the app
first can create owner or product rows that block restore. Use the original
owner mailbox in setup because the archive preserves durable account IDs and
attribution. Use a fresh sign-in for every person. Supply a later archive
with `--journal /absolute/path/to/later.rer` when restoring across known
erasures. This protection depends on keeping and supplying the later archive.
Gasket's archive commands operate on local state.
In a Linux container that leaves exited workers unreaped, run the archive
commands under a [child subreaper](RUN-LOCALLY.md#launch-with-one-command) so
the CLI can report the reason for a refused restore.

As owner, open **More → Automation** (`/app/automation`). Compare the recovered
record counts, sample asset and work IDs, and original attachment digests with
the source and the archive, then choose **Confirm restore drill**. The server
checks product counts and records the owner's attestation. A receipt records a
completed operation. Keep and verify the archive separately.

Import keeps the portable records and original file bytes. It disables PM
schedules and delegated resource grants, revokes service credentials, and
pauses connector subscriptions without their signing keys. It sets each
automation rule's pause reason to **Restored inactive; review before resuming**.
Review the restored rules and schedules before resuming them. Reissue grants
and credentials and rotate connector keys before reconnecting.
