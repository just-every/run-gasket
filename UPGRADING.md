# Upgrade an adapted Gasket checkout

Keep the Gasket release tag in your business branch's history. Track company
source changes in commits and keep live data in the installation. Before
upgrading, record the installed commit with `git rev-parse HEAD`, stop writes
and take a [backup](OPERATIONS.md#back-up-and-restore-gasket). Save the exact
company commit, archive, any later erasure journal and private configuration
together so you can rehearse recovery at the pre-upgrade version.

## Rehearse the merge

Start from a clean company branch. If you cloned Gasket directly, its remote is
usually `origin`. If `origin` points to your company repository, add the
seed once with `git remote add upstream https://github.com/just-every/run-gasket.git`
and use `upstream` below.

```sh
git fetch origin --tags
git log --oneline --decorate --tags -12
git show v0.1.3:RELEASE.json
git diff --name-status v0.1.2..v0.1.3
git switch -c upgrade/v0.1.3
git merge --no-ff --no-commit v0.1.3
```

The commands illustrate 0.1.2 to 0.1.3. Substitute your current and target tags
and read `RELEASE.json` at each intervening tag. Check migration names and
breaking changes, including from any seed commits your branch already contains.

- Separate example files and settings saved through the UI/API normally merge
  cleanly. The settings live in the database and travel with the archive. Setup
  writes tracked `src/branding.json`; if you customize it, commit that change
  and retain your chosen name and color when resolving an overlap.
- If you changed a file the seed also changed, review both sides with
  `git diff --name-only --diff-filter=U` and `git diff`. Preserve the
  upstream behavior your copy still uses and reapply your intended edits.
  Keep upstream release metadata and dependency versions unless your own
  distribution deliberately manages them.
- Preserve the names and bytes of migrations already applied on either side.
  If a new migration collides with an applied one, resolve the ordering with
  forward migrations and verify both starting databases before rollout.
- After resolving source files, regenerate derived files. If
  `sources.lock.json` conflicts, start from the incoming version using
  `git restore --source=MERGE_HEAD --staged --worktree sources.lock.json`.
  Stage source changes and new files before running the lock command. The
  merged lock must describe the combined checkout even if Git merged it cleanly.

```sh
# When CONTRACT.md or its generated views changed
node src/base/contract-docs.mjs write
# Stage the intended source and generated views before locking.
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
git add sources.lock.json
git diff --cached --check
```

Commit the merge and rehearse it in a separate checkout. Begin at the saved
pre-upgrade commit, restore a copy of the backup into that empty checkout and
run setup with the original owner mailbox. Stop the app, switch the rehearsal
checkout to the merged commit, and rerun `rer install` and `rer setup` against
its restored state. This exercises forward migrations on the old data.
Direct import at the new commit can refuse archives when migration history or
migration data has changed. Confirm asset and work IDs, custom fields, original attachments, site and
portal settings, and a restricted member's permissions. Check inactive
automation and run the focused product tests and `rer verify`. Keep the original
installation and pre-upgrade backup available until this works. Once forward
migrations have run on live data, recovery uses the old commit and its matching
pre-upgrade backup in a fresh checkout. Switching the code alone cannot reverse
a migration.
