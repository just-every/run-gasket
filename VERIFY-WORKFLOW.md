# Verify Gasket

Stop managed servers from the checkout root with `rer dev --stop` and
`rer preview --stop` before verifying. To install the test browser manually, run
`pnpm exec playwright install chromium` with the project's pinned Node and
pnpm on PATH.

## Local checks

```sh
rer verify
```

Full verification runs the foundation, product flows, request intake and
agent stock suites through `scripts/verify-app.mjs`. It also checks the
produced Worker and the public site's hydration. Select the foundation suite
with `GASKET_VERIFY_SHARD=foundation`.

```sh
GASKET_VERIFY_SHARD=foundation rer verify
```

The foundation builds the Worker and checks types, runtime, sign-in and the
run site. A focused product test that uses the HTTP harness needs an up-to-date
build. Put the pinned Node and pnpm on PATH before running these commands.

```sh
rer build
node tests/gasket/custom-fields.mjs
rer run test:requests
```

Use the test file or script relevant to the change. The Gasket launch and
[runtime download fallback](RUN-LOCALLY.md#when-runtime-downloads-fail) explain
how to select the pinned tools. Tests use isolated local Worker state.

After building, run `node tests/gasket/recurring-work.mjs` for the
[recurring shift exercise](docs/preventive-work.md#try-two-weekly-visits).
It calls the product's actions, views and page renderers with demo members,
restarts the local Worker on the same D1 installation and checks the saved
orders against a calendar of expected visits. It runs only the preventive
work catch-up rule and does not exercise sign-in or the full cron trigger.

## Generated views and source lock

To change `CONTRACT.md`, regenerate the acceptance and claims views before
checking them. Stage new files before updating the edition source lock so the
authoring tool sees the intended source. Check both generated views and the
lock before committing.

```sh
node src/base/contract-docs.mjs write
node src/base/contract-docs.mjs check
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
```

[AGENTS.md](AGENTS.md) records the repository's authoring instructions. Gasket's
CI jobs are declared in [.github/workflows/verify.yml](.github/workflows/verify.yml).
They check the generated views and source lock, run the foundation suite and
exercise product suites in parallel jobs.
