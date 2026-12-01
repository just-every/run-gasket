# Atlas Robotics

Atlas Robotics is a fictional 120-person Berlin startup that ships
warehouse robots and services pilot fleets from its integration workshop.
This example uses built-in setup answers, portal names and labels, register
fields and the existing chase rule. Apply it in a clean company checkout.

## Installed brand and customer intake

Copy [branding.json](branding.json) to `src/branding.json` before the first
`rer dev`, or supply its values as `APP_NAME` and `PRIMARY_COLOR` in private
setup answers with your owner email. This version also reads static theme
tokens. In the company checkout, set `--rer-accent`, `--rer-link` and
`--rer-focus` in `public/rer-theme.css` and `--blue` in
`public/fonts/fonts.css` to `#006353`. Set the intake mark's alt text in
`src/gasket/ui/requests.ts` to `Atlas Robotics`. These are business source
overrides. Keep them in a company commit, regenerate its source lock, and
review those paths when [upgrading](../../UPGRADING.md).

Finish the site as **Berlin Integration Workshop**. The current site form
lists U.S. zones and UTC. Set `Europe/Berlin` through the normal
`POST /api/gasket/site.configure` action with
`{"name":"Berlin Integration Workshop","timezone":"Europe/Berlin","leadDays":7}`
using the owner session and same-origin request. Reload the Site page to
check the saved zone.

In **More → Request portals**, create **Atlas Robotics Fleet Support**.
Select **Anyone with a published label** and give consent for this test portal.
Publish the test asset below as **ATLAS-042 · Report a robot fault**. Open the
published link in a signed-out browser and check the name and label. Keep
customer-specific information out of public label names.

## Register and escalation

1. Under **More → Custom fields**, create **Fleet channel**, entity **Asset**,
   type **Single choice**, scope **Organization**, options **Pilot** and
   **Production**, and mark it required. The API equivalent is
   `customfield.save` with `entityType: "asset"`, `type: "single"`,
   `scope: "organization"`, `options: "Pilot,Production"` and `required: true`.
2. Register **Dockrunner 42**, tag **ATLAS-042**, in **Integration Bay 2**
   with Fleet channel **Pilot**. Use **Filter custom fields** on Assets to
   confirm it appears, then open it to see the saved value. The JSON register,
   estate search and CSV take the same `field` ID and `value=Pilot`. Find the ID
   in the create response or the form's field selector. See the
   [custom-field API](../../API.md#register-custom-fields).
3. Under **More → Notices → Chase rule**, approve a reminder one day before
   due, response expected within one day, lead escalation one day overdue
   and supervisor escalation three days overdue. The API action is
   `chase.rule` with `remindBeforeDays: 1`, `responseWithinDays: 1`,
   `leadAfterDays: 1` and `supervisorAfterDays: 3`. This gives the workshop
   lead a day to coordinate repairs before pilot shipment. Notices are in-app.

## Handoff and recovery drill

Invite a Maintainer such as **Mira Vogt** at `mira@atlas-robotics.example`
and assign **Inspect ATLAS-042 docking sensor** to her. Check that she can
submit the assigned work and is refused another person's work, People and
access, approval, and the register CSV. See the
[local handoff procedure](../../RUN-LOCALLY.md#hand-off-to-a-second-person).

Use the [fresh-install restore procedure](../../OPERATIONS.md#back-up-and-restore-gasket).
Compare the site clock, public portal and label, asset field, CSV, chase-rule
revision, and Mira's original assignment and role. Sign in again as the
owner and as Mira. Review automation before resuming it.

Run `node tests/gasket/atlas-adoption.mjs` from the seed root with its pinned
Node runtime after `rer build`. The exercise creates two disposable installations
and checks the domain settings, permissions and archive round trip.

The 0.1.2 → 0.1.3 Git rehearsal merged the example directory and the source
branding cleanly. A separate trial that gave the company distribution its own
`package.json` version produced a content conflict. Taking the seed's release
version and checking the regenerated lock resolved that trial.
