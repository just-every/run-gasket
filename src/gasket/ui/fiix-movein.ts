import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import type { Input } from '../input'
import { FIIX_SCOPE, fiixJobs, previewFiix, type FiixAttention } from '../movein/fiix-assets'
import { backLink, card, field, fileField, form, h, hidden, table } from './html'
import { page } from './shell'

const path = '/app/move-in/fiix'

const attentionTable = (items: FiixAttention[]) => table(['Source field', 'Rows', 'What happens to the data'],
  items.map(item => [item.field, item.rows, item.reason]), 'Fiix field mapping notes', { wrap: [0, 2] })

export async function fiixPage(env: Bindings, actor: Actor, url: URL) {
  const { jobs } = await fiixJobs(env, actor)
  const upload = h`<form method="post" action="${path}/preview" enctype="multipart/form-data" class="gk-form">
    ${hidden('returnTo', path)}
    ${fileField('Fiix asset export (CSV)', 'assets', { required: true, accept: '.csv', hint: 'In Fiix, select equipment on the asset list and choose Export. Include Code, Name and Location.' })}
    ${field('Default location', 'defaultLocation', { required: false, attrs: 'maxlength="160"', hint: 'Used for rows with a blank location.' })}
    <div class="gk-actions"><button type="submit">Preview Fiix assets</button></div>
  </form>`
  const journal = jobs.length ? table(['File', 'Progress', 'Actions'], jobs.map(job => [job.filename, `${job.state} · ${job.checkpoint} of ${job.total} rows`,
    ['queued', 'applying', 'failed'].includes(job.state) ? form('fiix.job', path, h`${hidden('job', job.id)}${hidden('action', 'resume')}`, 'Continue import', { secondary: true, layout: 'gk-inline' })
      : ['completed', 'undoing'].includes(job.state) ? form('fiix.job', path, h`${hidden('job', job.id)}${hidden('action', 'undo')}`, job.state === 'undoing' ? 'Continue undo' : 'Undo this move-in', { secondary: true, layout: 'gk-inline' }) : '',
  ]), 'Fiix imports', { wrap: [0, 2] }) : h`<p>No Fiix imports yet.</p>`
  return page(env, 'Move in from Fiix', actor, h`${backLink('/app/move-in', 'Move in')}<h1>Move in from Fiix</h1>${card('Upload an asset export', upload)}${card('Fiix import journal', journal)}`, { url })
}

export async function fiixPreviewPage(env: Bindings, actor: Actor, input: Input, url: URL) {
  const preview = await previewFiix(env, actor, input)
  const unchanged = preview.accepted.filter(row => row.unchanged).length
  const accepted = preview.accepted.slice(0, 50)
  return page(env, 'Fiix asset preview', actor, h`${backLink(path, 'Move in from Fiix')}<h1>Fiix asset preview</h1>
    <p class="gk-lede">${preview.accepted.length - unchanged} to create · ${unchanged} already imported · ${preview.rejected.length} rejected. No assets have been written.</p>
    ${preview.attention.length ? card('Fields to review', attentionTable(preview.attention)) : ''}
    ${preview.rejected.length ? card('Rejected rows', table(['Source', 'Reason'], preview.rejected.map(row => [row.location, row.reason]), 'Rejected Fiix rows', { wrap: [0, 1] })) : ''}
    ${accepted.length ? card('Accepted rows', h`${table(['Row', 'Tag', 'Name', 'Location', 'Result'], accepted.map(row => [row.row, row.tag, row.name, row.location, row.unchanged ? 'Already imported' : 'Create']), 'Accepted Fiix rows', { wrap: [2, 3] })}${preview.accepted.length > accepted.length ? h`<p>Showing the first ${accepted.length} accepted rows.</p>` : ''}`) : ''}
    <p>${FIIX_SCOPE}</p>
    ${accepted.length ? form('fiix.apply', path, h`${Object.entries(preview.carry).map(([key, value]) => hidden(key, value))}${hidden('fingerprint', preview.fingerprint)}`, 'Apply accepted rows') : ''}`, { url })
}
