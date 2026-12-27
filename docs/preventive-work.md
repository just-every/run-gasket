# Preventive work

A schedule says when a visit is due. The work order holds the assignment, results and review for that visit. Visit dates use the site's time zone.

## Start a shift

1. Open **Work**. The count of calendar schedules ready to issue is separate from the work order counts. Use the linked visit to find the earliest one. In **Schedules**, match the asset tag, schedule title and **Next due**. If **Open work** has a number, open that order. The name there is the current assignee. **Default maintainer** is for future orders.
2. For a visit with no order, check the other due schedules too. **Create due work orders** on **Work** or **Schedules** issues all eligible work for the site. It opens **All open**, including orders issued ahead of time. Repeating the command leaves existing orders in place. Follow **Next page** if needed.
3. Open the order. Under **Assignment**, choose **Assign to**, add a handoff note if useful and press **Assign**. The maintainer finds it under **Work → Assigned to me**.
4. The maintainer can **Save results** partway through. Wait for confirmation. After an interruption, open that same number again and check the saved answers and checklist revision before continuing. Re-enter anything missing. An overdue order can also appear under **In progress**. **Today** counts it once.
5. **Submit for review** puts the order in **Waiting for review**. It may show in **Done today**. A reviewer can find it under **Overdue and downtime** in the menu. After **Return for more work**, the maintainer reads the reason in **Reviews**, corrects the same order, saves and submits again.
6. Only **Approve and close** advances the schedule for completed work. The reviewer must be an owner or supervisor who did not do the work. Check **Current schedule** on the closed order or **Next due** in **Schedules**. The next morning, compare the asset's history with **All open** and **Work calendar**. A visit still waiting to be issued has no order to plan.

## Check why a date moved

Open **Schedules** and match the asset tag and name, or the location for a schedule without an asset. Choose **Skips and deferrals** under the schedule title to jump to its history. The link beside **Calendar** takes you to the whole table. These links appear when there are requests.

In a narrow column, read one block at a time. On a wider screen, read across one row. Match the tag or location again on a new printout. A schedule can change position when its date changes.

- **Next due** is the date on the schedule now. An inactive schedule can still show its saved date. A dash means the date is unavailable.
- **Due at request** shows when that visit was due. The **Reason**, **Decision** and any note concern that visit. **Defer to** is the proposed date. Only an approved deferral moves the visit to that date. An approved skip stays in the history as a missed visit.
- **Requested** and **Decided** use UTC, which can fall on a different day from the site clock. Compare **Decided** times to find the last decision. The newest request can still be waiting. If decision times match or one is missing, the sheet cannot establish their order.

For example, an approved deferral might have moved tray TR-14’s June 7 paper count to June 9. If that tray now shows June 14, use June 14 for the next count. A second tray with the same title has its own dates.

Select the schedule title in the history to return to its row in **Schedules**. For an untitled schedule, use the tag or location. If an older entry has no label that distinguishes it, leave the match open instead of guessing from the title or date.

## Set up the first visit

For an empty register, go to **Assets → Register an asset**. Enter an asset tag such as `LBL-07`, a name such as `Label printer` and a location such as `Paper bench`. Press **Register asset**. Use the existing asset if the tag is already registered.

## Write a checklist

On **Schedules**, under **Checklists**, enter a checklist name and steps, one per line. For a practice run, use `Printer clean` with `Wipe casing` and `Check tray` on separate lines. Press **Write checklist**, then return to **Schedules**.

A plain line is a check the maintainer marks **Pass**, **Needs attention** or **Fail**. Add parts after a `|` to type a step. Use `number °C -25..-18` (a unit and inclusive limits, with either side optional), `text`, `options none, light, heavy | fail on heavy`, or `photo`. `when step 1 is fail` makes a step apply only after that answer, and `meter Cabinet temperature` keeps a number as that meter's reading (same unit).

A step keeps its identity in a new revision when its label stays the same; to rename one, add `key` and the key shown on the checklist page.

To change a checklist, open it and **Publish a new revision** with a note of what changed. Work orders keep the revision they were created with, so a new revision never changes work already issued.

A lead can also approve the checklist's **Failed-step rule**: which results (Fail, Needs attention or both) raise a correction, its severity and how many days it is due in. When a maintainer records such a result, Gasket records that step's finding and raises a corrective work order for the same maintainer, carrying the step, the note, the readings and the evidence. The maintainer acknowledges the correction before submitting it, and the original failure counts as resolved only when a supervisor approves the correction; closing the inspection leaves the correction open on the board.

## Schedule it on an asset

Check for an existing schedule first. Two schedules on the same asset can each issue work. Under **Schedule preventive work**, choose the asset and checklist, give the work a title and choose a default maintainer or **Assign later**. Enter **Every (days)** or **Or every (months)**, **First due** and **Cadence**, then press **Create schedule**.

- **Fixed dates** counts from the planned date. A holiday can move a visit without shifting later weeks. Late approval leaves the next distinct visit due even if it is already overdue. Several dates moved onto the same allowed day count as one visit.
- **From completion** counts from the local day of approval. A weekly visit due May 17 and approved early on May 3 is next due May 10. Approval on May 10 then leads to May 24 because the May 17 visit was already closed.

For a counter, choose **Or by meter** and set **Counter: every (units)**. When combining a calendar and a meter, choose whether either or both must be due.

### Try two weekly visits

The [local exercise](../VERIFY-WORKFLOW.md#local-checks) uses a controlled clock and an empty practice site with one day of lead time. Use `LBL-07` and the checklist above. Set two schedules for March 8, 2027, every seven days. Use fixed dates for **Case clean** and completion cadence with **Runs through closures** for **Tray clean**. Add March 8 as a holiday under **Calendar**.

On March 10 the case is overdue from March 9 and the tray from March 8. Issue twice and find two orders total. Save one result, open the order again the next day, finish and submit it. Return it for a clearer note, correct it and resubmit. Submit the other order too. Both dates hold until approval. With both approved March 16, **Case clean** is due March 15 and **Tray clean** March 23. Issue the outstanding case visit. On March 17 **Work calendar** should show that one overdue order and the asset history should have three orders.

## Create due work orders

The installation's scheduler checks every 15 minutes while running. Closing your browser does not tell you whether the scheduler stopped. Both automatic and manual issue use the site's lead time, including the last day of the window. The owner sets it on **Site** from 0 to 90 days, with 7 days as the default. A reading can also trigger work when a meter is due.

After an interruption, check **Schedules → Automatic scheduling** for the last run, recorded gaps and late issues. **Automation** in the menu shows paused rules and recent executions. The owner can use **Run catch-up now** under **Preventive work** for an enabled rule. Recheck **Open work** before acting on a cancelled visit.

An older schedule may still point to a visit already closed. When **Already closed** appears with no open work, follow **Check calendar dates**. Verify the linked history and proposed date. To accept it, leave the settings unchanged and choose **Save change**. This keeps the original work order. If the same visit also has an open order, compare the two records first. A reviewer can return a submitted duplicate and a lead can cancel a confirmed duplicate with a reason. Resolve that open order before saving the calendar.

## Inspection routes and calibration

An **inspection route** under **Schedules** is two or more stops, each an asset and the checklist done there. Give it **Repeat every (days)** and a **First due** date and Gasket issues a run on its own once each date is within the site's lead time: one work order per stop, each pinned to its checklist's current revision. A failed reading raises its follow-up on that stop alone; a stop that cannot be done is recorded as missed with a reason and stays open, and a supervisor can sign the run off only once every stop is closed.

A **calibration task** is a schedule on an instrument. Its procedure's number steps with limits are the tolerances, and its grace (days) is how long after the due date it still reads due rather than overdue. Routes and calibration tasks can name **required tools**: whoever does the work records which one they used (its serial or asset number) before submitting. Calibration work also needs its certificate, attached under **Inspection evidence** and marked as the certificate. When it is approved, the certificate becomes the instrument's next version, with the procedure revision, the tools used, and whether the readings were in tolerance. Gasket reads the readings against the limits; it does not certify the instrument.

## Assign and raise work

A lead assigns or reassigns any open work order from its page, under **Assignment**. Each maintainer sees their own list under **Assigned to me**.

For something that needs fixing now, open the asset and use **Raise corrective work**: say what needs doing, when it is due and who does it.

## Change, cancel, merge and reopen work

Under **Assignment**, a lead can cancel a work order with a reason, or merge a duplicate repair into the work order that carries on: the duplicate is cancelled with a link to it and keeps its own photos and records. **Changes to this work order** lists every cancellation, reschedule, reopening and merge with its reason. A cancelled work order, or a reviewed repair whose fault came back, can be reopened with a reason; a reopened repair goes back for rework and a fresh review.

Cancelling a preventive order leaves the visit owed. The scheduler will not reissue that occurrence. A lead can reopen the cancelled order with a reason while the visit is still current and has no other open order. To issue a replacement when due, use **Create due work orders**. Keep working on that replacement once issued. After approval, the cancelled order stays in history.

For an overdue visit without open work, a lead can **Ask to skip** with a reason. Only an approved skip advances that visit, and the missed occurrence stays listed under **Skips and deferrals**.

## Seasons, weekdays, holidays and deferrals

Under **Calendar**, add holidays or shutdown windows with **Add closed days**. Dates move forward to the next allowed day under the schedule's months, weekdays and closure settings. Issued work keeps its due date and checklist revision when you change the calendar. The [JSON command](../API.md#recurring-work) can preview the next five dates before and after an edit.

A lead can ask to defer the current visit up to the schedule's deferral limit. An independent owner or supervisor approves a deferral or skip before anything moves. An approved deferral moves the issued order too. Choose a date that has not already been closed or skipped for that schedule. On a site with one owner and no supervisor, the owner approves their own exception request by ticking the single-approver confirmation, and the decision is labelled so.

Through the JSON door (`workorders.bulk`), a lead can assign, reschedule or cancel many work orders at once: a preview first lists each one's outcome and what else it touches, such as a schedule or open follow-up work, without changing anything, then each work order succeeds or fails on its own.

Next: [Doing the work](doing-the-work.md).

## Reminders, blockers and escalation

Gasket reminds the assignee a day before work is due and again once it is overdue, under **More → Notices** and on the work order. The assignee answers **I am on it** or **Report a blocker**: parts, access, skill or production, with who owns it, the next action and when it is promised. If nobody answers, or the work stays overdue, the leads are told, and after longer the supervisors; a blocker that misses its promised date is chased too. A lead sets these days under **Chase rule**. Handing overdue work to someone else is a lead's decision and keeps its overdue age.

## Work-order email

With an email provider configured, assignees receive a link when Gasket generates, assigns, reassigns, reschedules or returns their work. Eligible independent reviewers receive a link when work is ready for review. Open **More → Notices** to choose which events email you, set quiet hours in the site's time zone, and see delivery status. The email link takes you to the work order after you sign in. A provider's acceptance and your work acknowledgment are recorded separately.
