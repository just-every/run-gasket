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

Local export creates a private archive with an integrity receipt and explicit
exclusions. The foundation has no product-domain tables or background jobs; an
edition's archive contains the supported domain tables and resources that its
adapter declares. Owner/auth, bookkeeping, private settings and
transient runtime state are excluded. Import validates and restores atomically
into an empty destination; confirmed reset preserves export archives. Run setup
after restore to establish a fresh owner. Each first-party seed verifies local
export/import/export equivalence across its supported resources. Remote transfer
is available only when the adapter declares complete resource coverage.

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

## Fault reports by email

In **Settings → Request portals**, create an authenticated portal with no
required custom fields. Publish an asset target for each asset operators may
report by email. Supply the following optional Worker bindings in the
self-owned deployment's environment or its private mode-0600 `--env-file`.

| Binding | Value |
| --- | --- |
| `GASKET_INBOUND_ADDRESS` | The mailbox handled by your relay, such as `faults@example.com`. |
| `GASKET_INBOUND_PORTAL` | The ID after `/request/` in that portal's **Open portal** link. |
| `GASKET_INBOUND_SECRET` | An installation-specific, randomly generated secret of at least 32 characters, shared privately with your relay. |

Configure your self-hosted mail relay to accept the fault mailbox only through
authenticated submission where it can verify the sender's exact mailbox. Bind
the sender address to the account authenticated by the relay. For each accepted
message, make this HTTPS request from the relay, with the original MIME bytes as
the body:

```http
POST /hooks/gasket/request-email
Content-Type: message/rfc822
Authorization: Bearer <shared relay secret>
X-Gasket-Envelope-To: faults@example.com
X-Gasket-Verified-Sender: <mailbox verified by the relay>
```

Set the two `X-Gasket` headers from the relay's authenticated sender and actual
envelope recipient. Gasket checks the verified sender against both the MIME
`From` and the installation's active human members. Keep the bearer credential
and authorization header out of delivery logs. The relay can send the body from
a spool file with an HTTP client's binary mode, such as `curl --data-binary
@message.eml`, using its private HTTP configuration for the headers.

Operators send a new message from their work address with a subject such as
`Asset: PUMP-22`, a plain-text description, and optional JPEG or PNG photos.
The signed-in portal lists the exact asset tags, and an asset's fault form
fills the email subject for that asset. Preserve the original `Message-ID`
when retrying. A `201` with a request number confirms intake. A replay from
the same sender returns `200` with the same number while their access is
active. Retry temporary `5xx` failures with the same message.
For a permanent rejection, relay the reason and reference to the sender; after
correcting it, the operator sends a new message. Owners and leads can see recent
rejections under **Requests → Rejected fault emails**. The application accepts
up to five photos, with 1.5 MB per photo, 3 MB combined and 4.5 MB on the wire.

Installation archives retain requests, photos and relay outcomes. To enable
email intake on a restored installation, supply its own relay bindings.

## Model runs

Agent runs (More, Agent runs) stay off until the installation has `AI_ENABLED` set to `true` and an `AI_API_KEY`. `AI_BASE_URL` names any OpenAI-compatible chat endpoint (default OpenAI's `/v1`; HTTPS only) and `AI_DEADLINE_MS` the wait before a run is recorded as uncertain (default 45000). `deploy.json` declares them for a self-owned deployment: the key is an optional secret, never a variable, and no door, export, audit entry or error returns it. A managed hosting deployment does not declare these settings yet, so runs are unavailable there. Each run is one provider call that may be billed: the grant's dollar budget is a ceiling on reserves and reported usage priced at the owner's per-million-token rates, not a reconciliation against the provider's own bill, so compare the export's cost column with the provider's usage page.

## Hosted installation package

`packaging.json` declares Gasket's Worker build, DB migrations, native sign-in and mail providers. Run `pnpm run build`, then `pnpm delivery:spec` to update the committed deployment specification. `pnpm check:deployment-spec` refuses stale source policy or build output. Package with `node scripts/delivery/base/cli.mjs package --config packaging.json --output rer-package`; the output contains the descriptor, setup manifest, dispatch-only Managed workflow and delivery artifact. Generated packages stay outside source control.

Managed hosting supplies the RER mail relay URL, sender and private credential. Assisted hosting collects the selected provider's sender and private key; Cloudflare also requires its account ID. Configure a verified sender before sending production sign-in mail. Local development continues to suppress mail.


After a successful local archive command, open Settings, then Automation to
inspect the completed backup time, backup age and recovered snapshot time.
Keep the archive itself safe: a receipt does not prove the file is still present.
After a restore, compare original attachment digests and accepted records with
the source archive, then use Confirm restore drill. The server checks product
record counts and records the owner's explicit attestation. A failed or merely
staged import does not become a successful restore receipt or drill. Resume
individual PM schedules and automation rules only after this reconciliation;
rotate connector signing keys before deliberately reconnecting receivers.

## Business access during recovery

Keep `agent_door_access_revocations` in the backup for this installation.
When restoring older data, retain all unexpired denials from the current
database. If that history is incomplete, keep Business bearer access closed
until every previously issued token has expired. An older Worker may accept
a revoked token. Keep the updated Worker in service through the last expiry.
Installer grants stay local and must never be imported from another installation.
