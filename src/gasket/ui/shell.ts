import type { IntakeLanguage } from '../languages'
import { resourceGrants } from '../resource-authority'
// The app's shell from the owner's pick (desk app look H): a white left rail
// with the mark and heavy wordmark, the destinations with their counts, the
// site chip and the signed-in person at its foot; the page on the pale ground
// beside it. Under 900px the rail folds into a top bar with a menu.
import type { Bindings } from '../../auth.server'
import { branding } from '../../branding'
import { installationThemePath } from '../../installation-theme'
import { bindIds } from '../../bind-ids'
import { ICONS } from '../../icon-head'
import { ROLE_LABELS, can, type Actor } from '../actor'
import { site } from '../site'
import { railCounts } from '../today'
import { describeError, esc, h, initials, raw, type Html } from './html'
import { ICON } from './icons'
import { newId } from '../core'
import { canFollowRequests } from '../requests'

type Destination = { href: string; label: string; detail: string; icon: Html; show: (actor: Actor) => boolean; count?: 'work' | 'proposals' }

/** Every destination, by what the person may do. The second group is also the More page. */
export const NAV: Destination[] = [
  { href: '/app/messages', label: 'Messages', detail: 'Your direct conversations.', icon: ICON.people, show: actor => !actor.service && ['owner','lead','maintainer','supervisor'].includes(actor.role) },
  { href: '/app/my-requests', label: 'My Requests', detail: 'Follow faults you reported.', icon: ICON.work, show: canFollowRequests },
  { href: '/app', label: branding.copy?.workTitle ?? 'Work', detail: 'Today\'s work orders.', icon: ICON.work, show: () => true, count: 'work' },
  { href: '/app/assets', label: 'Assets', detail: 'The equipment register.', icon: ICON.assets, show: () => true },
  { href: '/app/schedules', label: 'Schedules', detail: 'Preventive schedules and checklists.', icon: ICON.schedules, show: () => true },
  { href: '/app/parts', label: 'Parts', detail: 'Spares on the shelf.', icon: ICON.parts, show: () => true },
  { href: '/app/proposals', label: 'Proposals', detail: 'Schedules, corrective work and counts an agent prepared for approval.', icon: ICON.proposals, show: actor => can(actor, 'proposal.prepare') || can(actor, 'proposal.decide'), count: 'proposals' },
  { href: '/app/board', label: 'Overdue and downtime', detail: 'Overdue work, work waiting for review, follow-ups, assets down and low parts.', icon: ICON.board, show: actor => can(actor, 'board.read') },
  { href: '/app/stores', label: 'Stores', detail: 'Stockouts, parts demand by asset and work, slow and dead stock, turns and count accuracy.', icon: ICON.board, show: actor => can(actor, 'board.read') },
  { href: '/app/performance', label: 'Performance', detail: 'Backlog hours and age, PM compliance, planned and reactive work, schedule attainment.', icon: ICON.board, show: actor => can(actor, 'board.read') },
  { href: '/app/dashboards', label: 'Maintenance dashboards', detail: 'Save a date range for PM compliance and failure downtime.', icon: ICON.board, show: actor => can(actor, 'board.read') },
  { href: '/app/availability', label: 'Availability', detail: 'Production time, planned and down time, availability and unknown coverage by line and asset, with each outage.', icon: ICON.board, show: actor => can(actor, 'board.read') },
  { href: '/app/bad-actors', label: 'Downtime Pareto', detail: 'Downtime ranked by asset, line, failure mode and reason, with repeats, repair cost and documented lost production.', icon: ICON.board, show: actor => can(actor, 'board.read') },
  { href: '/app/reliability', label: 'Reliability', detail: 'Live vibration warnings, failure history and reliability measures.', icon: ICON.board, show: actor => can(actor, 'board.read') },
]
export const SETTINGS: Destination[] = [
  { href:'/app/settings/devices', label:'Devices', detail:'Enroll this browser and revoke lost devices.', icon:ICON.site, show:actor=>can(actor,'work.do') },
  { href:'/app/settings/language', label:'Display language', detail:'Your intake language and the organization default.', icon:ICON.site, show:actor=>actor.role!=='agent' },
  { href:'/app/settings/erasure', label:'Record erasure', detail:'Dependency preview and owner-confirmed erasure.', icon:ICON.site, show:actor=>actor.role==='owner' },
  { href:'/app/settings/reports', label:'Scheduled reports', detail:'Weekly report packs and delivery results.', icon:ICON.clock, show:actor=>can(actor,'history.export') },
  { href:'/app/planning', label:'Work calendar', detail:'Capacity, planned slots and conflicts.', icon:ICON.clock, show:actor=>can(actor,'work.assign') },
  { href:'/app/settings/resources', label:'Resource settings', detail:'Availability, qualifications and calibrated tools.', icon:ICON.people, show:actor=>can(actor,'work.assign') },
  { href: '/app/settings/rules', label: 'Automation rules', detail: 'Versioned site rules, previews and execution results.', icon: ICON.clock, show: actor => can(actor,'register.manage') },
  { href: '/app/settings/fields', label: 'Custom fields', detail: 'Typed register fields and location information.', icon: ICON.assets, show: actor => can(actor,'register.manage') },
  { href: '/app/request-response', label: 'Request response policy', detail: 'Priority targets, business hours and named escalation.', icon: ICON.clock, show: actor => can(actor,'work.assign') },
  { href: '/app/labels', label: 'Print labels', detail: 'Reprint QR and barcode identification.', icon: ICON.assets, show: actor => can(actor,'register.manage') },
  { href: '/app/requests', label: 'Requests', detail: 'Triage operator faults.', icon: ICON.work, show: actor => can(actor,'work.assign') },
  { href: '/app/request-portals', label: 'Request portals', detail: 'Configure bounded operator intake.', icon: ICON.site, show: actor => can(actor,'site.manage') },
  { href: '/app/metrics', label: 'Measure definitions', detail: 'KPI formulas, source freshness and unresolved data quality.', icon: ICON.board, show: actor => can(actor, 'board.read') },
  { href: '/app/agent-runs', label: 'Agent runs', detail: 'Grant a model run with a dollar budget and data scope, preview it, revoke it and export its cost history.', icon: ICON.board, show: actor => can(actor, 'agent.run') },
  { href: '/app/spend-policy', label: 'Spend policy', detail: 'Period envelopes, independent routing, delegations and overrides.', icon: ICON.parts, show: actor => can(actor, 'site.manage') },
  { href: '/app/automation', label: 'Automation', detail: 'Execution health, rule previews, pause and catch-up controls.', icon: ICON.clock, show: actor => can(actor, 'board.read') },
  { href: '/app/move-in/fiix', label: 'Move in from Fiix', detail: 'Preview a Fiix equipment export and add its assets to Gasket.', icon: ICON.movein, show: actor => can(actor, 'import.run') },
  { href: '/app/purchasing', label: 'Purchasing', detail: 'Suppliers, catalogs, cost centers and maintenance requisitions awaiting approval.', icon: ICON.parts, show: () => true },
  { href: '/app/move-in', label: 'Move in', detail: 'Review and import UpKeep or MaintainX exports and spreadsheets.', icon: ICON.movein, show: actor => can(actor, 'import.run') },
  { href: '/app/access', label: 'People and access', detail: 'Give access with a role, change roles and end access.', icon: ICON.people, show: actor => can(actor, 'site.manage') },
  { href: '/app/site', label: 'Site', detail: 'The site name and its time zone.', icon: ICON.site, show: actor => can(actor, 'site.manage') },
  { href: '/app/notices', label: 'Notices', detail: 'Work-order email preferences, delivery status and in-app reminders.', icon: ICON.clock, show: () => true },
  { href: '/app/move-in/limble', label: 'Move in from Limble', detail: 'Preview and import the Limble asset list.', icon: ICON.movein, show: actor => can(actor, 'import.run') },
  { href: '/app/templates', label: 'Work templates', detail: 'Reusable work with its title, instructions, priority and estimate.', icon: ICON.schedules, show: () => true },
  { href: '/app/teams', label: 'Teams', detail: 'Teams, their trades and people, and each team\'s open work.', icon: ICON.people, show: () => true },
  { href: '/app/codes', label: 'Codes and failures', detail: 'Criticality levels, failure mode, cause, remedy and risk codes, and failures by code.', icon: ICON.board, show: () => true },
  { href: '/app/audit', label: 'Audit trail', detail: 'Every change, who made it and when.', icon: ICON.audit, show: actor => can(actor, 'audit.read') },
]

const headers = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'strict-origin',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'content-security-policy': "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
}

const current = (path: string) => path === '/app' || path.startsWith('/app/work') ? '/app'
  : path.startsWith('/app/checklists') ? '/app/schedules'
  : [...NAV, ...SETTINGS].find(item => item.href !== '/app' && path.startsWith(item.href))?.href ?? ''

/** The site clock's short zone name, "EDT". */
export const zoneName = (zone: string, at = Date.now()) => new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(at).find(part => part.type === 'timeZoneName')?.value ?? zone

async function rail(env: Bindings, actor: Actor, here: string) {
  const [counts, place] = await Promise.all([railCounts(env, actor), site(env)])
  const link = (item: Destination) => {
    const count = item.count ? counts[item.count] : 0
    return h`<li><a href="${item.href}"${item.href === here ? raw(' aria-current="page"') : ''}>${item.icon}<span class="gk-nav-label">${item.label}</span>${count ? h`<b class="gk-nav-count${item.count === 'proposals' ? ' gk-nav-count-accent' : ''}">${count}</b>` : ''}</a></li>`
  }
  const steward=!can(actor,'work.assign')&&actor.role!=='agent'&&(await resourceGrants(env,actor)).some(g=>g.effective)
  const settings = SETTINGS.filter(item => item.show(actor)||(steward&&item.href==='/app/settings/resources'))
  return h`<aside class="gk-rail"><div class="gk-rail-head"><a class="gk-brand" href="/app"><img src="/brand/mark.svg" alt="" width="40" height="40"><span data-rer-name>${branding.name}</span></a>
    <input type="checkbox" id="gk-menu" class="gk-menu-toggle"><label for="gk-menu" class="gk-menu-button">${ICON.menu}<span>Menu</span></label></div>
    <div class="gk-rail-body"><nav class="gk-nav" aria-label="Main"><ul>${NAV.filter(item => item.show(actor)).map(link)}</ul>${settings.length ? h`<ul class="gk-nav-settings">${settings.map(link)}</ul>` : ''}</nav>
    <div class="gk-rail-foot">${place ? h`<p class="gk-site-chip">${ICON.pin}<span>${place.name}</span></p>` : ''}
    <p class="gk-person" title="${actor.email}"><span class="gk-avatar gk-avatar-me" aria-hidden="true">${initials(actor.name)}</span><span><strong>${actor.name}</strong><span class="gk-sub">${ROLE_LABELS[actor.role]}</span></span></p>
    <p class="gk-clock-note">${ICON.clock}<span>Dates and times in ${zoneName(actor.zone)}, the site's clock</span></p></div></div></aside>`
}

export async function page(env: Bindings, title: string, actor: Actor | null, body: Html, { url, status = 200, bar, script, language, documentReader = false }: { url?: URL; status?: number; bar?: Html; script?: string; language?: IntakeLanguage; documentReader?: boolean } = {}): Promise<Response> {
  const notice = url?.searchParams.get('notice'), error = url?.searchParams.get('error')
  const nav = actor ? await rail(env, actor, url ? current(url.pathname) : '') : ''
  const document = h`<!doctype html><html lang="${language?.locale ?? 'en-US'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · ${branding.name}</title>${raw(ICONS)}<link rel="preload" href="/fonts/inter/inter-variable-latin.woff2" as="font" type="font/woff2" crossorigin="anonymous"><link rel="stylesheet" href="/fonts/fonts.css"><link rel="stylesheet" href="${installationThemePath}"><link rel="stylesheet" href="/gasket.css"></head><body>
<a class="gk-skip" href="#main-content">${language?.text('skip') ?? 'Skip to content'}</a><div class="gk-app${actor ? '' : ' gk-app-bare'}">${nav}<main id="main-content" tabindex="-1" class="gk-main${bar ? ' gk-has-bar' : ''}">${notice ? h`<p class="gk-flash" role="status">${notice}</p>` : ''}${error ? h`<p class="gk-flash gk-error" role="alert">That did not work: ${describeError(error)}</p>` : ''}${body}</main></div>${bar ? h`<div class="gk-bar"><div class="gk-bar-inner">${bar}</div></div>` : ''}<script src="/workspace-forms.js" defer></script>${script ? h`<script src="${script}" defer></script>` : ''}</body></html>`
  const withReceipts = bindIds(document.html, '<g-id>').replace(/(<form\b(?=[^>]*method="post")[^>]*action="\/app\/[^"]+"[^>]*>)([\s\S]*?)(<\/form>)/g, (_whole, opening: string, fields: string, closing: string) => {
    if (opening.includes(' data-gk-preview>')) return opening + fields + closing
    const existing = fields.match(/name="__gk_save" value="([a-f0-9-]{36})"/i)?.[1]
    const id = existing || newId()
    const identity = existing ? '' : `<input type="hidden" name="__gk_save" value="${id}"><input type="hidden" name="__gk_source" value="${esc(url ? url.pathname + url.search : '/app')}">`
    return opening.replace(/>$/, ' target="_blank" rel="noopener">') + identity + `<noscript><p>Save results open in a new tab. Keep this draft until the result is confirmed. If the connection fails, <a href="/app/save-receipts/${id}" target="_blank" rel="noopener">check save receipt</a> before submitting again.</p></noscript>` + fields + closing
  })
  return new Response(withReceipts, { status, headers: {...headers, 'content-security-policy': headers['content-security-policy'] + `; script-src 'self'${documentReader ? "; worker-src 'self'" : ""}; connect-src 'self'`} })
}
