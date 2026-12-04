# Gasket: agent instructions

Gasket is a Run Edit Run seed at just-every/run-gasket with the run site run-gasket.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Work on Gasket

Lander-Regenerate: node src/base/contract-docs.mjs write

Read [README.md](README.md), [ONBOARDING.md](ONBOARDING.md) and
[CONTRACT.md](CONTRACT.md). Keep setup fields in `rer-setup.json`. Use the
private answers file for `OWNER_EMAIL` and approved `company` details. A
company name and time zone initialize the primary site in `gk_site`. Setup
reruns preserve site edits and audit history. The reporting page publishes
only company email, phone or website approved for public use.

Use [agent-surface.json](agent-surface.json) for MCP tool names, scopes and
classes and [the agent directory](docs/agents.md) for setup and use. After
changing the declaration, run `node scripts/agent-docs.mjs`. Preserve native
role checks, the sponsor’s live record access, independent human approvals
and consent for outbound effects and spend.

Require native sessions and authorize each private handler, including direct
server function transport. Keep secrets in server-only code. Preserve
maintenance evidence and its attribution. Use the owner’s reviewed move-in
door for company records and an empty destination for installation restore.

Regenerate contract views after editing the contract. Stage changed sources,
then run `node scripts/edition-authoring/cli.mjs lock` and its `check` command.
Use `rer verify` for the integration checks and `pnpm typecheck` for the seed.
