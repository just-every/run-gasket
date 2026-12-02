# Backup and restore

Your installation holds your Gasket records. `rer export` saves them in a
private archive. `rer import` restores a snapshot into an empty installation.

## Back up

Stop Gasket so the archive captures a consistent point. Choose a fresh path
in a private folder outside the checkout.

```sh
mkdir -p -m 700 "$HOME/gasket-backups" &&
  rer dev --stop &&
  rer export --output "$HOME/gasket-backups/gasket-$(date -u +%Y%m%dT%H%M%SZ).rer"
```

For a running preview, use `rer preview --stop` in place of the dev stop.
After a routine backup attempt, restart Gasket with `rer dev` or `rer preview`
if you stopped it. Check that the export succeeded before relying on the archive.

The archive includes the site, people, assets, meters and readings, parts and
movements, checklists, schedules, work orders with results, evidence, downtime,
findings and reviews, proposals, the move-in journal and the audit trail.
Record the archive path and source commit in your recovery log. Keep a private
copy in owner-controlled storage off this computer. Sign-in sessions and
private settings stay outside the archive.

## Test a restore or move to another computer

Use a fresh checkout at the archive's source commit with separate local state
and a free port. Install its pinned dependencies before importing. Set
`ARCHIVE` to the absolute path of the private backup and use the archived
owner's email for setup.

```sh
rer install &&
  rer import --input "$ARCHIVE" --yes &&
  rer setup --owner-email owner@example.com --port 8791 &&
  rer dev
```

Sign in again as the owner and a staff member. Check the record counts,
original work and asset links, audit history and attachment digests. In
Settings → Automation, the owner can confirm the restore drill after
reconciliation. Restored schedules and automation start paused. Review
them before resuming and rotate connector signing keys before reconnecting
receivers.

## Recover from an accidental deletion

1. Pause writes and scheduled work. Export the current damaged installation to
   a **different** archive for undo. Keep the original stopped for the repair.
2. Use a separate empty checkout at the good archive's source commit. Set
   `ARCHIVE` to the good archive's absolute path and `DAMAGED_ARCHIVE` to the
   undo archive's absolute path. Stage the undo archive as a private
   checkout-relative journal, then restore the good archive there.

   ```sh
   (
     set -e
     umask 077
     rer install
     mkdir -p .rer/local/recovery
     journal_dir=$(mktemp -d .rer/local/recovery/journal.XXXXXXXX)
     trap 'rm -f "$journal_dir/later.rer"; rmdir "$journal_dir"' EXIT
     install -m 600 "$DAMAGED_ARCHIVE" "$journal_dir/later.rer"
     rer import --input "$ARCHIVE" --journal "$journal_dir/later.rer" --yes
   )
   ```

   If the journal fences older data, preserve the erasure when planning the
   repair.
3. Compare that scratch restore with the damaged copy and the audit trail.
   Identify the accidental deletions, later additions and edits, deliberate
   deletions and access changes. Import restores the whole snapshot into empty state.
   Prefer recovering the affected records alone when their IDs, dependencies
   and attribution can be preserved. Rehearse the repair in scratch first.
4. Confirm the repaired counts, original links, later work and allowed and
   denied sign-ins before reopening. Keep the damaged archive until those
   checks pass and the owner has confirmed the recovery.

Use `rer reset --yes` only when you deliberately want to clear a local
installation and have proved that the replacement preserves the records you
intend to keep.
