# Fernleaf Field Services

Fernleaf is a fictional 40-person landscaping and grounds-maintenance company
in Portland, Oregon. Its Eastside Grounds and Westside Grounds crews maintain
commercial properties. Irrigation & Enhancements handles irrigation repairs
and seasonal installations. The crews share a yard and shop, so the equipment
register needs to show which crew normally maintains each machine.

## Try the installation

Put `rer` on PATH. From the root of a fresh Gasket checkout, copy the example
brand and start the app.

```sh
cp examples/fernleaf-field-services/branding.json src/branding.json
rer dev
```

Open the private `RER_OPEN` link and finish setup if prompted. Check that the
Lobby, sign-in and workspace say **Fernleaf Field Services** and use the
forest-green accent. Under the sidebar’s **Site** (`/app/site`), save the site name
**Fernleaf Portland Yard** and the time zone **America/Los_Angeles**.

## Set up the customer request form

In the sidebar’s **Request portals** (`/app/request-portals`), create **Report a
grounds or irrigation issue**. To try the form as a customer on this local
instance, choose **Anyone with a published label** and confirm public intake.
Under **Site request fields**, add the optional text question **Where on the
property is the issue?** Under **Published targets**, choose the **location**
label type, enter **Cedar Court Offices**, and approve publishing its identity.
Open its scoped form in a signed-out browser profile. Confirm the portal
heading, location, extra question and Fernleaf branding appear. Send a sample
request and check its receipt and the saved request under **Requests**.

## Track each machine's home crew

Under the sidebar’s **Custom fields** (`/app/settings/fields`), define **Home crew**
as an optional **Single choice** field for **Asset** records with **Current site**
scope. Enter one choice per line.

```text
Eastside Grounds
Westside Grounds
Irrigation & Enhancements
```

Register the sample equipment on **Assets** (`/app/assets`).

| Tag | Name | Location | Category | Home crew |
| --- | --- | --- | --- | --- |
| MOW-07 | 52-inch stand-on mower | Portland Yard | Mower | Eastside Grounds |
| MOW-12 | 36-inch walk-behind mower | Portland Yard | Mower | Westside Grounds |
| IRR-03 | Irrigation pressure test kit | Portland Yard | Irrigation | Irrigation & Enhancements |

Select **Home crew** under **Filter custom fields** and leave **Value** blank.
All three assets should show their crew in the register. Enter
`Irrigation & Enhancements` to find only **IRR-03** and use **Download register
CSV** to export the same selection. For the JSON search, use
`GET /api/gasket/search` with `kind=asset`, the ID in the register URL’s
`field` parameter, and `value=Irrigation+%26+Enhancements`.

## Escalate missed maintenance before the next route

Open **Notices** (`/app/notices#rule`) from the sidebar and approve these thresholds.

| Chase rule setting | Calendar days |
| --- | ---: |
| Remind before due | 2 |
| Response expected within | 1 |
| Escalate to leads after | 1 |
| Escalate to supervisors after | 3 |

This gives crews two days to plan around shop time and brings overdue equipment
to a lead's attention the next day. Gasket sends an in-app escalation three
days after the due date to active supervisors, or to the owner until Fernleaf
adds a supervisor. Check **Rule 1** and the thresholds on the Notices page
after saving.
