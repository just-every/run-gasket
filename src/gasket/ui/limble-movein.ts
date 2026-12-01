import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { GasketError } from '../core'
import type { Input } from '../input'
import { limbleBlockers, limbleJobs, limbleOriginal, previewLimble } from '../movein/limble'
import { backLink, card, describeError, field, fileField, form, h, hidden, table } from './html'
import { page } from './shell'

export { limbleOriginal }

const PATH = '/app/move-in/limble'

function upload(defaultLocation = '') {
  return card('Upload the asset list', h`<form method="post" action="${PATH}/preview" enctype="multipart/form-data" class="gk-form" data-gk-preview>
    ${hidden('returnTo', PATH)}
    ${fileField('Limble asset list', 'assets', { required: true, accept: '.csv,.xlsx', hint: 'In Limble, open Manage Assets → Bulk Actions → Update Assets and download List of Assets.' })}
    ${field('Default location', 'defaultLocation', { value: defaultLocation, required: false, attrs: 'maxlength="160"', hint: 'Used for rows without a Location column value.' })}
    <div class="gk-actions"><button type="submit">Preview Limble assets</button></div>
  </form>`, { id: 'limble' })
}

export async function limblePage(env: Bindings, actor: Actor, url: URL) {
  const jobs = await limbleJobs(env, actor)
  const entries = await Promise.all(jobs.map(async job => {
    const partial = ['queued', 'applying', 'failed'].includes(job.state)
    const reversing = ['undoing', 'rolling_back'].includes(job.state)
    const blockers = job.state === 'completed' || reversing ? await limbleBlockers(env, job.id) : []
    const actions = blockers.length
      ? h`<ul>${blockers.map(blocker => h`<li>${blocker.asset}: ${blocker.reason}</li>`)}</ul>`
      : h`${partial || reversing ? jobForm(job.id, 'resume', reversing ? 'Continue reversal' : 'Continue import') : ''}
          ${partial ? jobForm(job.id, 'rollback', 'Roll back import') : ''}
          ${job.state === 'completed' ? jobForm(job.id, 'undo', 'Undo import') : ''}`
    return [h`${job.filename ?? 'Limble asset list'} <a href="${PATH}/${job.id}/original">Download original</a>`,
      `${job.state.replaceAll('_', ' ')} · ${job.checkpoint} of ${job.total} rows reviewed`, actions]
  }))
  return page(env, 'Move in from Limble', actor, h`
    ${backLink('/app/more', 'More')}<h1>Move in from Limble</h1>
    ${upload()}
    ${entries.length ? card('Limble journal', table(['File', 'Progress', 'Actions'], entries, 'Limble imports', { wrap: [0, 2] })) : ''}`, { url })
}

function jobForm(id: string, action: 'resume' | 'undo' | 'rollback', label: string) {
  return form('limble.job', PATH, h`${hidden('job', id)}${hidden('action', action)}`, label, { secondary: true, layout: 'gk-inline' })
}

export async function limblePreviewPage(env: Bindings, actor: Actor, input: Input, url: URL) {
  try {
    const preview = await previewLimble(env, actor, input)
    const unchanged = preview.accepted.filter(row => row.alreadyImported).length
    return page(env, 'Limble asset preview', actor, h`
      ${backLink(PATH, 'Move in from Limble')}<h1>Limble asset preview</h1>
      <p class="gk-lede">${preview.accepted.length - unchanged} new · ${unchanged} already imported · ${preview.rejected.length} rejected. Review the rows before applying.</p>
      ${preview.rejected.length ? card('Rejected rows', table(['Row', 'Reason'], preview.rejected.map(row => [row.row, row.reason]), 'Rejected Limble rows', { wrap: [1] })) : ''}
      ${preview.accepted.length ? card('Accepted rows', h`
        ${table(['Row', 'Tag', 'Asset', 'Location', 'Source parent', 'Outcome'], preview.accepted.slice(0, 50).map(row =>
          [row.row, row.tag, row.name, row.location, row.parent || '—', row.alreadyImported ? 'Already imported' : 'Create']), 'Accepted Limble assets', { wrap: [2, 3] })}
        ${preview.accepted.length > 50 ? h`<p>Showing the first 50 accepted rows.</p>` : ''}`) : ''}
      ${preview.attention.length ? card('Field mapping', table(['Source field', 'Where it goes'], preview.attention.map(item => [item.field, item.reason]), 'Limble field mapping', { wrap: [0, 1] })) : ''}
      <p>Make, dates and Up/Down values stay in asset notes. Download the original from the journal after applying.</p>
      ${preview.accepted.length ? form('limble.apply', PATH, h`
        ${hidden('fingerprint', preview.fingerprint)}${Object.entries(preview.carry).map(([key, value]) => hidden(key, value))}`,
      'Apply Limble assets', { multipart: true }) : ''}
    `, { url })
  } catch (error) {
    if (!(error instanceof GasketError) || error.status !== 400) throw error
    return page(env, 'Move in from Limble', actor, h`
      ${backLink(PATH, 'Move in from Limble')}<h1>Move in from Limble</h1>
      <p role="alert">${describeError(error.code)}</p>${upload()}
    `, { url, status: 400 })
  }
}
