import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { showInstant } from '../dates'
import { workEmailEvents, workEmailView } from '../work-email'
import { card, checkbox, field, form, h, table, woNumber } from './html'

const STATUS: Record<string, string> = {
  queued: 'Queued',
  deferred: 'Held for quiet hours',
  suppressed: 'Disabled in your preferences',
  excluded: 'Work or access changed',
  unconfirmed: 'Submission unconfirmed',
  uncertain: 'Submission uncertain',
  accepted: 'Accepted by provider',
  rejected: 'Provider rejected email',
  rate_limited: 'Provider rate limited email',
  failed: 'Email delivery failed',
  development: 'Suppressed by development mail',
}

export async function workEmailCards(env: Bindings, actor: Actor) {
  if (actor.role === 'agent') return ''
  const { preferences, deliveries, problems } = await workEmailView(env, actor)
  const prefs = card('Work-order email preferences', form('workemail.preference', '/app/notices#work-email',
    h`<fieldset><legend>Email me about</legend>${workEmailEvents.map(({ event, label }) => checkbox(label, event, !preferences.disabled.includes(event)))}</fieldset>
      <p>Quiet hours use the site time zone (${preferences.timezone}). Leave both times blank to receive email at any hour.</p>
      <div class="gk-grid">${field('Quiet hours start', 'quietStart', { type: 'time', required: false, value: preferences.quietStart })}
      ${field('Quiet hours end', 'quietEnd', { type: 'time', required: false, value: preferences.quietEnd })}</div>`,
    'Save email preferences'), { id: 'work-email' })
  const event = (row: typeof deliveries[number]) =>
    h`<a href="/app/work/${row.work}">${woNumber(row.number)}</a><span class="gk-sub">${workEmailEvents.find(item => item.event === row.event)?.label}</span>`
  const status = (row: typeof deliveries[number]) => h`${row.reason === 'mail_off' ? 'Email delivery is turned off'
    : row.reason === 'inactive_restore' ? 'Excluded after restore' : STATUS[row.state]}
    ${row.reason && ['unconfirmed', 'uncertain', 'rejected', 'rate_limited', 'failed'].includes(row.state) ? h`<span class="gk-sub">${row.reason.replace(/_/g, ' ')}</span>` : ''}`
  return h`${prefs}${card('My work-order emails', h`<p>Provider acceptance and work acknowledgment are recorded separately.</p>
    ${deliveries.length ? table(['Work order', 'Email status', 'Event time'], deliveries.map(row => [event(row), status(row), showInstant(row.createdAt, actor.zone)]), 'Work-order emails') : h`<p>No work-order emails yet.</p>`}`,
  { id: 'work-email-history' })}
  ${actor.role === 'owner' ? card('Work-order email problems', problems.length
    ? table(['Work order', 'Recipient', 'Email status', 'Event time'], problems.map(row => [event(row), row.recipient, status(row), showInstant(row.createdAt, actor.zone)]), 'Recent work-order email problems')
    : h`<p>No work-order email problems recorded.</p>`, { id: 'work-email-problems' }) : ''}`
}
