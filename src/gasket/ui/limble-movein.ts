import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import type { Input } from '../input'
import { limbleJobs, previewLimble } from '../movein/limble'
import { backLink, card, field, fileField, form, h, hidden, table } from './html'
import { page } from './shell'

const PATH = '/app/move-in/limble'

export async function limblePage(env: Bindings, actor: Actor, url: URL) {
  const jobs = await limbleJobs(env, actor)
  return page(env, 'Move in from Limble', actor, h`
  ${backLink('/app/more', 'More')}<h1>Move in from Limble</h1>
  ${card('Upload the asset list', h`<form method="post" action="${PATH}/preview" enctype="multipart/form-data" class="gk-form">
    ${fileField('Limble asset list', 'assets', { required: true, accept: '.csv,.xlsx', hint: 'In Limble, open Manage Assets → Bulk Actions → Update and download List of Assets.' })}
    ${field('Default location', 'defaultLocation', { required: false, attrs: 'maxlength="160"', hint: 'Used for rows without a Location column value.' })}
    <div class="gk-actions"><button type="submit">Preview Limble assets</button></div>
  </form>`, { id: 'limble' })}
  ${jobs.length ? card('Limble journal', table(['File', 'Progress', 'Actions'], jobs.map(job => [
    job.filename, `${job.state} · ${job.checkpoint} of ${job.total} rows reviewed`,
    ['queued', 'applying', 'failed', 'undoing'].includes(job.state) ? jobForm(job.id, 'resume', 'Continue import')
      : job.state === 'completed' ? jobForm(job.id, 'undo', 'Undo unchanged assets') : '',
  ]), 'Limble imports', { wrap: [0, 2] })) : ''}`, { url })
}

function jobForm(id: string, action: 'resume' | 'undo', label: string) {
  return form('limble.job', PATH, h`${hidden('job', id)}${hidden('action', action)}`, label, { secondary: true, layout: 'gk-inline' })
}

export async function limblePreviewPage(env: Bindings, actor: Actor, input: Input, url: URL) {
  const preview = await previewLimble(env, actor, input)
  const unchanged = preview.accepted.filter(row => row.alreadyImported).length
  return page(env, 'Limble asset preview', actor, h`
    ${backLink(PATH, 'Move in from Limble')}<h1>Limble asset preview</h1>
    <p class="gk-lede">${preview.accepted.length - unchanged} new · ${unchanged} already imported · ${preview.rejected.length} rejected. Review the rows before applying.</p>
    ${preview.rejected.length ? card('Rejected rows', table(['Row', 'Reason'], preview.rejected.map(row => [row.row, row.reason]), 'Rejected Limble rows', { wrap: [1] })) : ''}
    ${preview.accepted.length ? card('Accepted rows', h`
      ${table(['Row', 'Tag', 'Asset', 'Location', 'Outcome'], preview.accepted.slice(0, 50).map(row =>
        [row.row, row.tag, row.name, row.location, row.alreadyImported ? 'Already imported' : 'Create']), 'Accepted Limble assets', { wrap: [2, 3] })}
      ${preview.accepted.length > 50 ? h`<p>Showing the first 50 accepted rows.</p>` : ''}`) : ''}
    <p>Limble parent IDs, dates and Up/Down values stay in asset notes. Additional source columns stay in the original file.</p>
    ${preview.accepted.length ? form('limble.apply', PATH, h`
      ${hidden('fingerprint', preview.fingerprint)}${Object.entries(preview.carry).map(([key, value]) => hidden(key, value))}`,
    'Apply Limble assets') : ''}
  `, { url })
}
