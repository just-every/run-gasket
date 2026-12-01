import type { Bindings } from '../../auth.server'
import { can, siteZone, type Actor } from '../actor'
import { usd } from '../bad-actors'
import { allowContractorGrant, contractorPath, localContractorLink } from '../contractor-access'
import { maySeeRepairs, repairQueue, repairSubmissions } from '../contractor-repairs'
import { all, now, type Row } from '../core'
import { localNow, showDate, showInstant } from '../dates'
import { area, card, field, fileField, form, h, hidden, select, table, tag, woNumber, type Html } from './html'
import { page } from './shell'

const repairState: Record<string, string> = {
  approved: 'Quote approved', submitted: 'Awaiting supervisor review', returned: 'Returned for correction', accepted: 'Invoice matched and posted',
}
const workPath = (work: string) => `/app/work/${work}`
const dateField = (label: string, name: string, type = 'date', value = '') => field(label, name, { type, value })
const moneyField = (label: string, value = '', required = true) => field(label, 'amount', { type: 'number', value, required, attrs: 'min="0.01" step="0.01"' })

function grantState(repair: Row) {
  if (!repair.delivery) return 'No active grant'
  if (repair.delivery === 'failed') return 'Email failed'
  if (repair.delivery === 'pending') return 'Email delivery unconfirmed'
  if (repair.expires_at <= now()) return 'Grant expired'
  if (repair.redeemed) return 'Link used'
  return repair.delivery === 'local' ? 'Local link ready' : 'Link sent'
}

export async function contractorQueueCard(env: Bindings, actor: Actor) {
  if (!maySeeRepairs(actor)) return ''
  const rows = await repairQueue(env)
  return card('External repairs', rows.length
    ? table(['Work', 'Contractor', 'Approved quote', 'Repair', 'Access'], rows.map(row => [
      h`<a href="${workPath(row.work_order_id)}#contractor-repair">${woNumber(row.work_number)} · ${row.work_title}</a>`,
      row.contractor, usd(row.quoted_cents), tag(repairState[row.state]), grantState(row),
    ]), 'External repairs', { wrap: [0, 1] })
    : h`<p>Open an asset work order to approve a contractor quote and grant temporary access.</p>`)
}

function submissionFacts(submission: Row, zone: string, filePath: string) {
  return h`<dl><dt>Submitted</dt><dd>${showInstant(submission.submitted_at, zone)}</dd>
    <dt>Evidence</dt><dd>${submission.evidence || (submission.filename ? '' : 'Missing')}${submission.filename ? h`${submission.evidence ? h`<br>` : ''}<a href="${filePath}">${submission.filename}</a>` : ''}</dd>
    <dt>Time</dt><dd>${submission.minutes === null ? 'Missing' : `${submission.minutes} minutes`}</dd>
    <dt>Materials</dt><dd>${submission.materials || 'Missing'}</dd>
    <dt>Invoice</dt><dd>${submission.reference || 'Missing reference'} · ${submission.cents === null ? 'Missing amount' : usd(submission.cents)}</dd></dl>`
}

export async function contractorRepairCard(env: Bindings, actor: Actor, work: Row, repair: Row | null) {
  if (!maySeeRepairs(actor)) return ''
  const back = workPath(work.id)
  const assigner = can(actor, 'work.assign')
  if (!repair) {
    if (!assigner || !work.asset_id || !['open', 'in_progress', 'returned', 'submitted'].includes(work.status)) return ''
    const suppliers = await all(env, 'SELECT id,name,email FROM gk_suppliers WHERE active=1 ORDER BY name,id')
    const approval = suppliers.length ? form('contractor.quote', back, h`${hidden('workOrder', work.id)}
      ${select('Contractor supplier', 'supplier', suppliers.map(row => ({ value: row.id, label: `${row.name} · ${row.email}` })))}
      <div class="gk-grid">${field('Quote reference', 'quote')}${moneyField('Quoted total (USD)')}</div>
      ${area('Repair scope and required evidence', 'scope', { hint: 'Include only instructions and evidence requirements the contractor should see.' })}
      ${area('Service terms', 'terms')}
      <div class="gk-grid">${dateField('Qualification valid through', 'qualificationExpires')}${dateField('Insurance valid through', 'insuranceExpires')}
      ${dateField('Asset access starts (site time)', 'accessStarts', 'datetime-local', localNow(actor.zone, now()))}${dateField('Asset access ends (site time)', 'accessEnds', 'datetime-local')}</div>`, 'Approve quote') : h`<p>Add an active supplier in <a href="/app/purchasing">Purchasing</a> before approving a repair quote.</p>`
    return card('Send a repair to a contractor', approval, { id: 'contractor-repair' })
  }
  const current = h`${hidden('workOrder', work.id)}${hidden('revision', repair.revision)}`
  const link = assigner ? await localContractorLink(env, actor, repair) : null
  const grant = assigner && allowContractorGrant(repair) ? form('contractor.grant', back, h`${current}${hidden('priorGrant', repair.grant_id)}
    ${dateField('Grant expires (site time)', 'grantExpires', 'datetime-local', localNow(actor.zone, repair.access_ends))}
    <p class="gk-hint">${repair.grant_id ? 'A new link ends the previous link and its session.' : 'The link can be used once and opens only this repair during the approved access window.'}</p>`,
  repair.grant_id ? 'Replace contractor link' : 'Grant contractor access', { secondary: true }) : ''
  const submissions = await repairSubmissions(env, repair.id)
  const review = repair.state === 'submitted' && can(actor, 'work.review') && repair.approved_by !== actor.id && repair.work_status !== 'cancelled'
    ? h`<h3>Supervisor decision</h3>${form('contractor.review', back, h`${current}${hidden('decision', 'accept')}`, 'Accept and post invoice')}
      ${form('contractor.review', back, h`${current}${hidden('decision', 'return')}${area('Reason for return', 'reason')}`, 'Return for correction', { secondary: true })}` : ''
  return card('External repair', h`<p>${tag(repairState[repair.state])}</p>
    <dl><dt>Contractor</dt><dd>${repair.contractor} · ${repair.recipient}</dd>
    <dt>Approved quote</dt><dd>${repair.quote_reference} · ${usd(repair.quoted_cents)}</dd>
    <dt>Scope</dt><dd>${repair.scope}</dd><dt>Service terms</dt><dd>${repair.terms}</dd>
    <dt>Qualification valid through</dt><dd>${showDate(localNow(actor.zone, repair.qualification_until - 1).slice(0, 10))}</dd>
    <dt>Insurance valid through</dt><dd>${showDate(localNow(actor.zone, repair.insurance_until - 1).slice(0, 10))}</dd>
    <dt>Asset access window</dt><dd>${showInstant(repair.access_starts, actor.zone)} to ${showInstant(repair.access_ends, actor.zone)}</dd>
    <dt>Contractor access</dt><dd>${grantState(repair)}${repair.expires_at ? h` · expires ${showInstant(repair.expires_at, actor.zone)}` : ''}</dd></dl>
    ${link ? h`<p><a href="${link}" rel="noreferrer">Open local contractor portal</a></p>` : ''}
    ${grant}
    ${repair.return_reason ? h`<p><strong>Returned:</strong> ${repair.return_reason}</p>` : ''}
    ${submissions.map((row, index) => h`<details class="gk-details"${index === 0 ? h` open` : ''}><summary>${index === 0 ? 'Latest submission' : 'Earlier submission'} · ${showInstant(row.submitted_at, actor.zone)}</summary>${submissionFacts(row, actor.zone, `/app/contractor-evidence/${row.id}`)}</details>`)}
    ${review}`, { id: 'contractor-repair', extra: h`<a href="/app/purchasing">Purchasing</a>` })
}

export async function contractorPortal(env: Bindings, job: Row, submitted: boolean) {
  const zone = await siteZone(env)
  const base = contractorPath(job.id)
  const previous = (await repairSubmissions(env, job.id))[0]
  return page(env, 'Contractor repair', null, h`<h1>Contractor repair · ${woNumber(job.work_number)}</h1>
    ${card('Approved repair', h`<p>${job.contractor} · ${tag(repairState[job.state])}</p><dl>
      <dt>Scope and required evidence</dt><dd>${job.scope}</dd><dt>Service terms</dt><dd>${job.terms}</dd>
      <dt>Approved quote</dt><dd>${job.quote_reference} · ${usd(job.quoted_cents)}</dd>
      <dt>Access expires (site time)</dt><dd>${showInstant(job.expires_at, zone)}</dd></dl>`)}
    ${submitted ? h`<p role="status">Submission saved for supervisor review.</p>` : ''}
    ${job.return_reason ? card('Returned for correction', h`<p>${job.return_reason}</p>`) : ''}
    ${previous ? card('Latest submission', submissionFacts(previous, zone, `${base}/evidence/${previous.id}`)) : ''}
    ${job.state !== 'submitted' ? card('Submit repair evidence and invoice', h`<form method="post" action="${base}" enctype="multipart/form-data" class="gk-form">
      ${hidden('revision', job.revision)}
      ${area('Completion evidence', 'evidence', { required: false, value: previous?.evidence, hint: 'Describe the work and include the results requested in the scope.' })}
      ${fileField('Evidence photo', 'photo', { accept: 'image/png,image/jpeg', hint: 'One PNG or JPEG up to 1.5 MB. Attach it again if it belongs with this revision.' })}
      ${field('Minutes worked', 'minutes', { type: 'number', required: false, value: previous?.minutes ?? '', attrs: 'min="0" step="1"' })}
      ${area('Materials used', 'materials', { required: false, value: previous?.materials, hint: 'List each material and quantity, or enter None.' })}
      <div class="gk-grid">${field('Invoice reference', 'reference', { value: previous?.reference ?? '', required: false })}${moneyField('Invoice total (USD)', previous?.cents == null ? '' : (previous.cents / 100).toFixed(2), false)}</div>
      <p>Incomplete submissions can be returned. Acceptance requires evidence, time, materials and an invoice that matches the approved quote total.</p>
      <button type="submit">Submit for review</button></form>`) : ''}`)
}

export function contractorEntryPage(env: Bindings, repair: string, proof: string) {
  return page(env, 'Open contractor repair', null, h`<h1>Open contractor repair</h1>${card('One-time access', h`<p>Continue in the browser you will use to submit this repair.</p>
    <form method="post" action="${contractorPath(repair)}/enter" class="gk-form">${hidden('proof', proof)}<button type="submit">Open repair</button></form>`)}`)
}

export function contractorFailurePage(env: Bindings, status: number, message: string, back?: Html) {
  return page(env, 'Contractor repair', null, h`<h1>Contractor repair</h1><p role="alert">${message}</p>${back}`, { status })
}
