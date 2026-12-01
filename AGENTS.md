# Agent instructions

Lander-Regenerate: node src/base/contract-docs.mjs write
Lander-Regenerate: node scripts/edition-authoring/cli.mjs lock

## Launch for review

Launch an existing checkout for review from its root.

```sh
rer dev
```

- It installs and sets up a fresh checkout by itself and prints progress; a
  first launch can take several minutes. Give the shell tool at least 10
  minutes. If the tool times out, run the same `rer dev` again: it resumes.
- Never run install, setup, reset or deploy for this, and never ask for an
  email, port, password or answers file.
- Give the owner the `RER_READY` address. Treat `RER_OPEN` as a local sign-in
  credential and follow the owner’s instructions for handling it.
- A review launch supplies its own local owner and port. If pinned tool
  acquisition fails, follow the [runtime recovery steps](RUN-LOCALLY.md#when-runtime-downloads-fail),
  then retry the same `rer dev`.
- If a Linux container reports a setup failure after claiming its first owner,
  see [setup cleanup recovery](RUN-LOCALLY.md#when-local-setup-cannot-stop-its-temporary-processes).
- `RER_READY` is the app address. `RER_OPEN` signs in as a local operator
  and must be kept private. Gasket suppresses local email.
- Stop the app with `rer dev --stop`. If a start is refused, the message names
  the cause and the next command: run that command.

Without `rer` on PATH, install it once with `npx -y @runeditrun/rer cli install`
or the installer script: `curl -fsSL https://runeditrun.com/install.sh | sh`.
For the current shell, run `export PATH="$HOME/.local/bin:$PATH"` after installing.

## Run it locally

`rer dev` handles installation and setup for a local review. For an explicit
owner installation, follow [Run it locally](RUN-LOCALLY.md). Gasket uses the
exact `@runeditrun/rer` version in `package.json` and the installer adapter
at `scripts/installer/local.mjs`.

If pinned Node or pnpm acquisition fails, use the
[runtime download fallback](RUN-LOCALLY.md#when-runtime-downloads-fail) and
resume the original command. Legacy `rer dev --login` uses the same automatic
sign-in as `rer dev`. Local development sends no external email.

Stop managed `dev` and `preview` servers before building or verifying. Run
`rer verify` or the focused commands in [Verify workflow](VERIFY-WORKFLOW.md).
The typecheck uses checkout-local, gitignored `.cache/typecheck.tsbuildinfo`.

## Work on Gasket

Gasket already ships a maintenance domain. Read [README.md](README.md) for the
product, [the adaptation guide](README.md#adapt-gasket-to-your-business) for
branding, register fields and workflow rules, and [ONBOARDING.md](ONBOARDING.md)
for its installer and import adapter.

After changing tracked source, stage the changes and run
`node scripts/edition-authoring/cli.mjs lock`, then
`node scripts/edition-authoring/cli.mjs check`. Include `sources.lock.json`.
When changing `CONTRACT.md`, regenerate its views before locking.

When adding private HTTP routes or Start functions, reuse native sessions and
enforce authorization in every server function handler, including direct
transport calls; route guards alone are insufficient. Use server-only modules
and dynamic imports inside `createServerFn` handlers so secrets never enter the
client. Consult the pinned Base migration recipe and default-seed reference and
run equivalent direct unauthenticated transport checks.

Keep actual Queue/Cron handlers and named Worker exports in `src/server.ts`
when adding those capabilities. The dispatcher only selects HTTP ownership; it
does not authenticate or catch failures.

`setup` builds, applies the installation migrations, prepares the first
owner and stops its temporary Worker. `dev`
serves actual Vite HMR with the same auth and data. Managed foreground servers
remain active in their first invocation; compatible repeated invocations reuse
the server and exit. Stop before build or verification.

`deploy --dry-run` validates and builds locally without provider requests. Real
owner-account deploy applies declared D1 migrations and checks health. Local
validation does not establish provider acceptance or remote health.

Read [the Gasket adaptation guide](ONBOARDING.md#adapt-gasket-to-a-business)
for the maintained branding, field and workflow settings. Read the rest of
`ONBOARDING.md` before changing the setup manifest or installer adapter. Keep `rer-setup.json` as the single setup manifest and
preserve the shared RER command path. The owner may change any source, core
schema, UI, framework or infrastructure. Preserve owner requirements and
applied migration history; choose any integration method and verify the result.
Roll useful implementations and tests into shared source where that supports
their maintenance.

Pinned reference: https://github.com/runeditrun/base/blob/79f61faef682f9d6cdb64e843cfbd3cf02887982/TANSTACK-START-MIGRATION.md
Native-session/runtime evidence: https://github.com/runeditrun/base/tree/79f61faef682f9d6cdb64e843cfbd3cf02887982/default-seed
