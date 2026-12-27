# Gasket changelog

## 0.1.9 (27 Dec 2026)

A visit approved late no longer hides the next one. A weekly or monthly schedule keeps every missed date due until someone completes or skips it. Approving early, moving a visit or changing site closures no longer issues the same visit twice. The Work page says how many calendar visits still need a work order, and Schedules shows who holds the open one.

Keep rer 0.2.245 and your settings. No migrations.

To go back, serve v0.1.8 again on the same data and settings. Schedules, work orders, deferrals and history stay, and no visit is issued twice. v0.1.8 again jumps past missed dates when a visit is approved late, so check overdue visits before approving there.

## 0.1.8 (12 Dec 2026)

Business can now verify the active Gasket owner before opening the app. Gasket also honors revocation of individual Business access tokens. Signed-in owners can create an owner key for sign-in without email. With rer 0.2.245, the owner link in preview and demo opens the work list after setup. After an archive restore, owners can re-invite maintainers without changing their role or assignments. When mail is off, the owner can copy a one-use invitation link.

## 0.1.7 — 2026-12-06

Pins @runeditrun/rer 0.2.208 so Gasket’s own GitHub Actions workflows can deploy the Run site and demo from the commit they check out.

## 0.1.6 — 2026-12-05

Install and build use rer 0.2.200. Explicit company setup can initialize the maintenance site. Fresh installations open with an editable Asset register walk-through template. Migration 0139 adds installation-local verification of the original owner's mailbox for sender checks.

## 0.1.5 — 2026-12-03

Install and build use rer 0.2.179; src/base/deployment-health.ts is refreshed from Base a9f9e1b6.
rer's operator account (operator@rer.invalid, signed in by `rer signin --as operator`) joins as an Agent on its first sign-in instead of being refused "not a member": it reads the register and work, and can only prepare proposals. No other account without a Gasket role gets in, and no member can change their own sign-in email to a @rer.invalid address.
Storeroom transfers with transit reconciliation, kit reservations across receipt bins, supplier bills and purchasing document drafts, repair plans and requisitions from a recorded fault, scoped contractor repairs with invoice acceptance, shutdown planning, work-order email alerts, relayed fault email in triage, overdue request routing, maintenance dashboards, vibration watches, an OPC UA gateway, browser-enrolled offline checklist work, source-linked checklist drafts, and UpKeep, Limble and Fiix move-in improvements.
Migrations 0115_spreadsheet_source_namespaces.sql to 0138_checklist_drafts.sql (24); four (0115, 0116, 0122, 0130) rebuild an existing table in place (copy, then swap) and keep its rows, and 0131 fills existing requests' escalation routes, so back up before updating.

## 0.1.4 — 2026-12-01

Local schedule checks keep Wrangler's D1 migration output and identify workerd startup failures.
Install and build use rer 0.2.168, which works in a Codex workspace sandbox with network access.
The agent door refuses a Business token that arrives before the first signed policy (Base f2a1828c).
Signed-in pages, the browser title, report PDFs and staff mail show the business name rer setup saves in src/branding.json instead of "Gasket"; long names wrap at 390 px.

## 0.1.3 — 2026-11-30

Release carries the site bundle for the Run Edit Run catalogue.

## 0.1.2 — 2026-11-27

The hosted demo starts again: the sample team are now native operators, so Ray's approval of the agent's proposal is accepted and the first start completes.

## 0.1.1 — 2026-11-26

Gasket is free, open source maintenance management (CMMS) for US maintenance teams. It runs on one Cloudflare Worker with D1, and the owner keeps every record.

Prepare Gasket for hosted installation with a deployment descriptor, a committed deployment specification, provider setup and managed mail. Maintenance workflows and retained equipment history remain available through native sign-in.

## 2026-10-28 — Contract structure and source records

The rewrite preserves the last judgement pin and separates current requirements, rulings, mechanism and evidence. It supplies no provider qualification or new completion judgement.

INT-001 evidence is updated by sx-gasket-c-i942, preserving sx-gasket-c-f2, on the exact candidate identified in its landing report. Its status remains partial; the prior review pin above continues to describe the other rows.

REPORT-010 has the tested PDF implementation slice cited below and remains partial; this does not rejudge the remaining clauses.

FIELD-006 and REPORT-001 are independently proved by the public-door and 1440 and 390 browser journeys in their rows, with ct permission and overtime-policy approval on 23 October 2026.

INT-002 is independently proved by the public-door and 1440/390 browser journeys cited in its row; the remaining audit baseline below is unchanged.

PLAN-004 implementation update, 27 October 2026: the earlier policy-review Gap for automatic qualification reminders is now covered for explicit owner-selected in-app reminders by qualificationPlanningJourney in `tests/gasket/planning.mjs`. The existing expiry automation control governs the selected lead window, inclusive expiry date, renewal occasion and deduplication; external delivery remains under PM-005. The same journey proves record retirement, correction audit and restricted planning views; safetyJourney in `tests/gasket/safety.mjs` proves fresh sign-off after replacement, and recoveryJourney in `tests/gasket/recovery.mjs` proves retired evidence remains ineligible after empty restore. These implementation proofs supersede those specific historical unproved statements only. Broader delegated record rights, authorized exceptions, full qualification retention, holds, erasure, anonymized audit and erasure-journal restore remain Gaps. PLAN-004 remains partial; no original acceptance sentence or CT rider is changed.

CT policy ruling, 26 October 2026, reviewed pin 17cecc3ff09c32082143087c894b67313f7da7c9: APPROVE WITH RIDERS for INT-001's conservative service-credential default. This resolves the pending policy decision only. INT-001 remains partial; no clause status or original acceptance point changes.

An active owner issues a credential only through that owner's ordinary authenticated member session with explicit issuance consent, a named client, an explicit nonempty scope selection and a fixed expiry at least one minute and at most 90 days after issuance. The service client acts on behalf of that issuing owner, identified separately by its credential; another member cannot be nominated. It is bearer authority entrusted to the owner's chosen client, not an independent human identity or a provider authorization.

The complete current allowlist is assets:read, work:read, parts:read, asset.create, asset.update, part.create, part.receive, part.count and workorder.create. Read scopes cover their documented collections and detail doors, including asset history. Each request must satisfy both its explicit credential scope and the issuing owner's current membership, ownership, site and record rights, together with the normal operation's server rules. A write scope does not imply a read scope. Today's installation has one site; these scopes are not a promise of per-asset or multi-site credential restrictions. There are no approval, administration, destructive or outbound scopes, no workspace access and no credential issuance or revocation through a service credential. Stock writes do not authorize spend, independent review or a provider send. Agent proposal and grant boundaries remain unchanged.

Reads and retries recheck live authority on every request; mutations also recheck it inside their database batch. Revocation and expiry refuse further use, including cached-result replay, and revocation never resurrects. Loss of required owner authority must refuse use; an ownership transfer must not rebind a credential to the successor. The conservative lifecycle requires replacement issuance after that loss rather than revival when ownership is later restored. Automatic invalidation across removal and reinstatement remains a named lifecycle Gap under INT-001 and ADMIN-003. Ending a browser session alone is not service revocation. Ownership changes, rotation and restoration must preserve existing records, audit and write-retry reconciliation.

The owner controls issuance, private one-time delivery and client storage. The application retains a nonrecoverable verifier, not a retrievable bearer value; metadata reads omit both token and verifier. Installation-controlled encryption remains required for recoverable provider secrets under ADMIN-008. Tokens must not enter URLs, logs, audit, exports or AI context. Rotation means ordinary owner issuance of a replacement and revocation of the predecessor; no automatic renewal, scope expansion or expiry extension is authorized. Unproved rotation, client custody and redaction coverage remain Gaps under ADMIN-008 and INT-001.

ADMIN-006 continues to own atomic, append-only attribution: service changes must identify the issuing owner and credential authority together with action, record, site and time, without bearer values. Issuance, revocation and ownership effects must remain attributable; secret-free credential metadata must distinguish service use from that owner's interactive work. Credential-specific use attribution and lifecycle-event coverage remain unproved Gaps under ADMIN-006 as inherited by INT-001; this policy ruling does not rejudge ADMIN-006's existing status.

ADMIN-007 and ADMIN-016 continue to own retention, holds, dependency-aware eligible erasure, per-type results, anonymized retained audit and prevention of resurrection. Existing indefinite retention and no automatic erasure remain; expiry or revocation is not data erasure. Write-retry receipts retain their existing reconciliation purpose and retention obligations. ADMIN-009 and GAS-11 continue to require a complete portable archive: retain permitted metadata and history, exclude usable authentication material including bearer verifiers, validate an empty restore before publication, and restore every credential inactive. The source is not revoked merely by export. The restored owner reconnects deliberately with newly issued credentials; no old credential is reactivated. Complete multi-site reconciliation, interrupted and resumed export, and remaining erasure and credential-lifecycle coverage remain named Gaps in their existing clauses.

The complete INT-001 target still includes maintenance records, procedures, assignments, execution and approvals through the same server authorization as screens, with pagination, documented errors and limits, complete OpenAPI examples and idempotent write keys. The current credential restrictions do not remove authorized member API operations or make the target permanently read-only. Complete target-entity and schema coverage and write keys beyond asset.create, asset.update, part.create, part.receive, part.count and workorder.create remain INT-001 Gaps. Interrupted or failed claims require manual reconciliation and never automatically repeat effects. Delegated service ownership remains an ADMIN-003 Gap. All existing integration, provider, migration, audit, export, restore and erasure targets and named Gaps remain in their original clauses. Policy approval supplies no implementation, provider, legal, accounting or physical-safety proof.

PLAN-004 gate correction, 27 October 2026: unchanged qualification facts preserve their evidence identity when reminder preferences change. Original qualification records receive distinct migrated identities; pre-identity immutable snapshots remain valid only for the original unchanged record. Retirement, replacement and factual corrections still require fresh sign-off. Expiry jobs retain qualification identity, expiry, explicit reminder consent, selected lead window and intended owner recipients before execution; the worker consumes those facts and rechecks live qualification and recipient authority in its write. Qualification reminder inputs and outputs remain owner-held; private evidence references are excluded from these job inputs. Automation health includes stored qualification notices for the owner. The existing planning, safety and recovery journeys cited in the rows prove this correction. PLAN-004 remains partial and PM-008 remains done. The historical judged-at pin is a baseline; this update concerns only the named planning and reminder behavior and does not rejudge other rows.

## Earlier implementation and review notes

**PLAN-004.** *Tier:* Core

**Requirement.** Planning matches required trades, certifications, availability, tools and reserved parts; expired qualifications or double-booked resources block or require an authorized recorded exception. Utilization separates assigned, productive and unavailable hours. The current planning door matches trades through team membership, dated qualification references, explicit availability, named work and BOM tools linked to the calibrated tool register, and BOM quantities held through parts reservations. It rechecks constraints on confirmation; subsequent absence, expiry and physical stock shortages remain visible as conflicts. Assigned hours are active slots; productive hours are approved wrench time, excluding travel, wait, administrative and legacy unclassified time. Capacity is explicit availability minus overlapping absence, with no inferred workday.

**Acceptance.**
1. target · **partial** Planning matches required trades, certifications, availability, tools and reserved parts; expired qualifications or double-booked resources block or require an authorized recorded exception.
2. Utilization separates assigned, productive and unavailable hours.
3. The current planning door matches trades through team membership, dated qualification references, explicit availability, named work and BOM tools linked to the calibrated tool register, and BOM quantities held through parts reservations.
4. It rechecks constraints on confirmation; subsequent absence, expiry and physical stock shortages remain visible as conflicts.
5. Assigned hours are active slots; productive hours are approved wrench time, excluding travel, wait, administrative and legacy unclassified time.
6. Capacity is explicit availability minus overlapping absence, with no inferred workday.
7. **Evidence.** `tests/gasket/planning.mjs` — qualificationPlanningJourney: expired high-voltage credential and booked shared tool refused, credential renewal and adjacent slot accepted, trade matching, required BOM reservations and stock shortage, tool calibration expiry, concurrent booking refusal, stale preview and handoff release; calendarPlanningJourney: assigned, approved productive and unavailable minutes with explicit capacity denominator. browserProof at 1440 and 390.
8. Existing reserved-parts and tool-use journeys remain in `tests/gasket/flows.mjs`. `tests/gasket/planning.mjs` qualificationPlanningJourney additionally proves owner-only retirement through JSON and form doors, refusal without authority or current revision, retained snapshots and released bookings, replacement identities, correction and retirement audit, owner-selected in-app expiry and renewal reminders through the real scheduler with pinned dates, pause and resume, deduplication and recipient isolation, provenance and private-reference exclusion from permitted planning reads; browserProof captures owner resources, permitted planning, renewal notices and refused slots at 1440 and 390. External reminder delivery remains PM-005 proof. `tests/gasket/safety.mjs` safetyJourney proves retirement and identical replacement facts require fresh sign-off. `tests/gasket/recovery.mjs` recoveryJourney reconciles retired qualification and tool evidence after empty restore without restoring eligibility. `tests/gasket/safety.mjs` safetyJourney also proves immutable pre-upgrade qualification snapshots survive the actual identity migrations and permit submission, reminder preference changes preserve record identity and sign-offs, and retirement or changed facts still require reapproval. `tests/gasket/planning.mjs` qualificationPlanningJourney proves retained reminder identity, expiry, consent and selected lead window, owner-only execution inputs and outputs, and exact qualification notice health accounting; browserProof submits reminder preferences and retirement at 1440 and 390. `tests/gasket/recovery.mjs` recoveryJourney proves those reminder inputs survive retirement and inactive empty restore. **Gap.** Ct approved the supported defaults with riders on 26 October 2026 at pin 3187a25e3796509296b1a846b70e3ce9884fe6d1: owner-only creation, editing and retirement of qualification and tool records; planning access under the existing work assignment right without expanded personnel or document access; visibly owner-entered references without issuing-body verification; hard blocks without overrides. This is a policy ruling, not independent implementation proof or completion. Gap: Broader delegated record rights; authorized recorded exceptions with approver, reason, audit, scope and expiry; qualification-specific retention minima, holds, eligible erasure, anonymized audit and erasure-journal restore proof. Current single-site planning access does not establish ADMIN-002 multi-site scope. Retirement retains personal evidence indefinitely and is not erasure. SAFE-001 retains qualified sign-offs, prerequisites and reapproval; SAFE-002 retains qualification links and complete audit packs; ADMIN-002 retains site scope. All existing planning, tool, calibration, reservation and utilization acceptance obligations remain.

**ADMIN-016.** *Tier:* Core

**Requirement.** The unfinished user and full maintenance-record erasure portion of ADMIN-007 remains a separate obligation. Owner-confirmed erasure must respect retention, legal holds and retained evidence obligations, preserve anonymized audit and prevent resurrection on later restore.

**Acceptance.**
1. target · **partial** The unfinished user and full maintenance-record erasure portion of ADMIN-007 remains a separate obligation.
2. Owner-confirmed erasure must respect retention, legal holds and retained evidence obligations, preserve anonymized audit and prevent resurrection on later restore.
3. **Evidence.** `src/gasket/record-erasure.ts`; `tests/gasket/search.mjs` retentionJourney invoking eraseFixture in `tests/gasket/record-erasure.mjs`: owner-only preview and confirmed form or JSON erasure, inactive non-owner identity anonymization, eligible unsigned work and original removal, explicit dependency counts, legal holds and minimum ages, signed, required and certificate work refusal, stale preview refusal, stable replay results and redacted audit; erasureGuards proves held former-contributor time preservation, retention of another record audit when an ended lead requests erasure, release followed by eligible work erasure, and deletion of mentioned comments with their notices; erasureScreens runs in push Verify at 1440 and 390.
4. `tests/gasket/recovery.mjs` recoveryJourney: inspect later archive bytes, refuse an older archive with the later erasure journal, restore anonymized identities and absent work and originals.
5. **Gap.** Conservative defaults adopted pending ct approval: only an interactive owner explicitly confirms the current dependency preview; erase only ended non-owner identities without domain dependencies and never-submitted unsigned work without retained evidence or unknown dependencies.
6. Keep inactive opaque identity markers, attributed audit structure and invitation-cancellation markers; redact eligible private payloads and invalidate older archive epochs atomically.
7. Erasure is refused when another record audit refers to the identity or work; retained audit details are preserved.
8. Full erasure of users with retained domain references, remaining maintenance record classes, complete dependency and copied-data reconciliation, and broader erasure coverage remain unproved. Signed, submitted, required, certificate, held and minimum-age evidence is retained. Prior recipient downloads remain outside local erasure. ADMIN-016 remains partial until ct approves these defaults and the remaining scope is proven.

**REPORT-006.** Delivery and assigned preparation policy approved with riders on 26 October 2026; see RULINGS.md RL-1. Approval supplies neither provider qualification nor inbox-delivery proof.

**ASSET-004.** Done covers every importer that exists today (MaintainX criticality and work categories); each later importer (MIG-001 through MIG-008) maps the codes its source carries this way before it ships.

**FIELD-009.** The prior acceptance delegated app, other-site, external-role and offline proof to receiving clauses; all outcomes remain acceptance here.

**ASSET-001.** Done covers the one site and the cost records that exist today; ADMIN-002 refuses reparenting across sites without rights at both, REPORT-001 rolls its work costs up this hierarchy, and MIG-001 places imported assets under the parents their source names, each before it ships.

**ASSET-006.** Done covers what exists today: one storeroom per site, assets without component parentage, tools as names and serial numbers as the only compatibility attribute; ASSET-001 gives components their own revisions, PART-001 shows stock per eligible storeroom, PLAN-004 links the named tools to its tool register and ASSET-009 adds model ranges once a model field exists, each before it ships.

**PLAN-006.** Done covers the identities that exist today (owner, lead, maintainer, supervisor and agent, all internal); requester and contractor access (ADMIN-004) and the requester conversation (REQ-004) keep these comments and their photos from requesters and contractors before they ship.

**PM-008.** Done covers every automatic capability that exists today (PM-001, PM-002, PM-006, ASSET-003, ASSET-008, PART-005 and BUY-006 vendor follow-up, whose reminder email outcomes are shown): PM-005/INT-004 add actual external delivery backlog and failures, PLAN-009 rules, INT-002 through INT-017 connector jobs and AGENT-001 through AGENT-009 autonomous jobs inherit these preview, control, authority, provenance and health obligations before they ship.

**PART-004.** Done covers what exists today: one storeroom per site with shelf locations as text; PART-001 adds bins and bin counts, and ADMIN-003's storeroom clerk and stores supervisor inherit counting and independent approval, each before it ships.

**PART-007.** Done covers what exists today (one storeroom per site and single-part receipts): PART-001 values stock per storeroom and bin, BUY-004 allocates one delivery's freight and tax across its lines before landing them, MIG-001 moves opening stock in with its source unit cost, and REPORT-001 carries these consumed and returned part values into work, asset, parent and site actual costs, each before it ships.

**PART-009.** Done covers what exists today (one site, replenishment documents, no controlled expiring lots or transfers): PART-003 adds expiring lots, PART-006 open transfer age and ADMIN-002 the site filter across sites, each to this report before it ships.

**BUY-001.** Done covers the current single site, roles and requisition door: ADMIN-002 adds site scope, ADMIN-003 buyer and purchasing rights, BUY-002 orders, BUY-003 independent spend approval and BUY-007 new external repair work, each inheriting active-supplier refusal for new purchasing before it ships.

**REPORT-002.** Done covers every source of outages and production time that exists today (downtime on work orders, declared production hours and hour meters); technician after-the-fact work FIELD-009, moved-in history MIG-001 and MIG-002, machine feeds INT-010 and INT-014, and production windows from PLAN-005 and INT-017 feed these definitions before they ship.

**REPORT-003.** Done covers every source of stops that exists today (downtime recorded on work orders); each later source of stops or operating time (technician after-the-fact work FIELD-009, moved-in history MIG-001 and MIG-002, machine feeds INT-010 and INT-014, parent and line roll-ups ASSET-001 and REPORT-002) records the same planned/failure classification and feeds these definitions before it ships.

**REPORT-005.** Done covers the cost and rate records that exist today; REPORT-001 makes its reconciled work cost this repair cost, and technician after-the-fact work FIELD-009, moved-in history MIG-001 and MIG-002 and machine feeds INT-010 and INT-014 feed failures through REPORT-002's definitions, each before it ships.

**REPORT-009.** Done covers all KPI capabilities and sources that exist today; REQ-007, FIELD-006, BUY-003 through BUY-008, REPORT-001 and REPORT-006 through REPORT-008, INT-001 through INT-017, MIG-001 through MIG-008 and AGENT-001 through AGENT-009 inherit the registry, retained source omissions, source-list and freshness obligations for every measure or source they add before shipping.

**AGENT-003.** Done covers current schedules and the single site; ADMIN-002 inherits permissioned cross-site cohort selection and ADMIN-003 inherits delegated reliability-lead rights before they ship.

**ADMIN-010 prior status note.** No remaining acceptance points for current recovery doors. Multi-site estate recovery is inherited by ADMIN-002 and ADMIN-009.

**REQ-005 prior status note.** Ct ruled 25 October 2026: active owners and leads only, within existing triage access; other recipients are denied and no additional request data is exposed. Escalation to assigned staff and groups remains missing under REQ-008, inheriting ADMIN-004 requester groups and ADMIN-002 site scope.

**PLAN-003 prior status note.** —

**PART-003 prior status note.** Controlled receipt sources now support bin, lot, serial and expiry selection, atomic source limits, replay refusal, linked usable and damaged returns, inspected source restoration and expiring lots in the stores report. Ct approved owner-only confirmed disposition on 23 October 2026 at 13:37Z. Historical unattributed issues and count variances refuse affected controlled stock rather than inventing a source. PART-001 inherits complete bin reconciliation, and FIELD-002 inherits offline reconciliation before those doors ship, as scoped in the approved campaign brief.

**REPORT-009 prior status note.** Numbered definitions include the retained AGENT-003 cohort and AGENT-004 outcome measures, exact event/coverage policies, unknown inputs and observational limits; authenticated source lists open retained proposals and both interval/work outcome assessments without altering them. Existing quality/recomputation journey and interval/outcome HTTP and browser journeys assert the acceptance points.

**SAFE-001 prior status note.** No remaining acceptance points.

**SAFE-002 prior status note.** No remaining acceptance points.

**AGENT-005 prior status note.** Signed-in agents read due dates, acknowledgments, findings, blockers, promises and linked reviews; query responsible people, escalate under the lead chase rule, propose version-bound human-approved reassignment and recommend closure only after complete independently approved linked outcomes.

## 2026-10-28 — Qualification erasure and stewardship carried from main

PLAN-004 implementation update, 28 October 2026: under the 27 October ruling, an active owner explicitly grants a named active person creation, correction and retirement of an exact qualification family or named tool within the operational primary site. Every write rechecks the live session, grant, current membership revision and operator generation atomically. Revocation and membership reinstatement cannot revive old authority; archives restore grants inactive. A steward receives only the necessary record facts, without private original references, contacts, unrelated personnel, work planning, reminder consent, erasure, retention or hold-release rights. Qualification erasure also redacts matching scope names and retained grant audit payloads, redacts released qualification-hold reasons and their audit payloads, names active refusal reasons in the preview, removes reminder captures and fences delayed captures using opaque evidence identities. Pre-identity captured inputs are matched to their recorded holder and qualification name. Unattributed older renewal notices prevent erasure until reconciled; their shared identity is never guessed. Authorized recorded exceptions remain absent, and additional operational sites remain owed under ADMIN-002. PLAN-004 remains partial; this update changes no original acceptance point or CT rider.

Main 493a71bbec740c941d1e0aeb760b0eb827efda18 retains PLAN-004 partial, with no status flips. Its exact-record stewardship, retention/copy erasure, inactive restore and new safety journeys are carried unchanged.

## 2026-10-17 — Target edition

Target edition: 17 October 2026.
