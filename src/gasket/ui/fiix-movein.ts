import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import type { Input } from '../input'
import { FIIX_SCOPE, fiixJobs, fiixReview, previewFiix, type FiixAttention } from '../movein/fiix-assets'
import { backLink, card, field, fileField, form, h, hidden, table } from './html'
import { page } from './shell'

const path = '/app/move-in/fiix'

const attentionTable = (items: FiixAttention[]) => table(['Source field', 'Rows', 'What happens to the data'],
  items.map(item => [item.field, item.rows, item.reason]), 'Fiix field mapping notes', { wrap: [0, 2] })
const rejectedTable = (rows: { location: string; reason: string }[]) => table(['Source', 'Reason'],
  rows.map(row => [row.location, row.reason]), 'Rejected Fiix rows', { wrap: [0, 1] })

const journalAction = (job: string, action: string, label: string) =>
  form('fiix.job', path, h`${hidden('job', job)}${hidden('action', action)}`, label, { secondary: true, layout: 'gk-inline' })

export async function fiixPage(env: Bindings, actor: Actor, url: URL) {
  const { jobs } = await fiixJobs(env, actor)
  const upload = h`<form method="post" action="${path}/preview" enctype="multipart/form-data" class="gk-form">
    ${hidden('returnTo', path)}
    ${fileField('Fiix asset export (CSV)', 'assets', { required: true, accept: '.csv', hint: 'In Fiix, select equipment on the asset list and choose Export. Include Code, Name and Location.' })}
    ${field('Default location', 'defaultLocation', { required: false, attrs: 'maxlength="160"', hint: 'Used for rows with a blank location.' })}
    <div class="gk-actions"><button type="submit">Preview Fiix assets</button></div>
  </form>`
  const journal = jobs.length ? table(['File', 'Progress', 'Actions'], jobs.map(job => {
    const pending = ['queued', 'applying', 'failed'].includes(job.state)
    return [
      job.reviewed ? h`<a href="${path}/${job.id}">${job.filename}</a>` : job.filename,
      `${job.state} · ${job.checkpoint} of ${job.total} source rows checked`,
      !job.reviewed ? 'Preview the same CSV and apply again to continue.'
        : pending ? h`${journalAction(job.id, 'resume', 'Continue import')}${journalAction(job.id, 'rollback', 'Cancel and remove imported assets')}`
        : job.state === 'rolling_back' ? journalAction(job.id, 'rollback', 'Continue cancellation')
        : ['completed', 'undoing'].includes(job.state) ? journalAction(job.id, 'undo', job.state === 'undoing' ? 'Continue undo' : 'Undo this move-in') : '',
    ]
  }), 'Fiix imports', { wrap: [0, 2] }) : h`<p>No Fiix imports yet.</p>`
  return page(env, 'Move in from Fiix', actor, h`${backLink('/app/move-in', 'Move in')}<h1>Move in from Fiix</h1>${card('Upload an asset export', upload)}${card('Fiix import journal', journal)}`, { url })
}

export async function fiixPreviewPage(env: Bindings, actor: Actor, input: Input, url: URL) {
  const preview = await previewFiix(env, actor, input)
  const unchanged = preview.accepted.filter(row => row.unchanged).length
  const accepted = preview.accepted.slice(0, 50)
  return page(env, 'Fiix asset preview', actor, h`${backLink(path, 'Move in from Fiix')}<h1>Fiix asset preview</h1>
    <p class="gk-lede">${preview.accepted.length - unchanged} to create · ${unchanged} already imported · ${preview.rejected.length} rejected. No assets have been written.</p>
    ${preview.attention.length ? card('Fields to review', attentionTable(preview.attention)) : ''}
    ${preview.rejected.length ? card('Rejected rows', rejectedTable(preview.rejected)) : ''}
    ${accepted.length ? card('Accepted rows', h`${table(['Row', 'Tag', 'Name', 'Location', 'Parent', 'Result'], accepted.map(row => [row.row, row.tag, row.name, row.location, row.parentTag ?? '—', row.unchanged ? 'Already imported' : 'Create']), 'Accepted Fiix rows', { wrap: [2, 3, 4] })}${preview.accepted.length > accepted.length ? h`<p>Showing the first ${accepted.length} accepted rows.</p>` : ''}`) : ''}
    <p>${FIIX_SCOPE}</p>
    ${accepted.length ? form('fiix.apply', path, h`${Object.entries(preview.carry).map(([key, value]) => hidden(key, value))}${hidden('fingerprint', preview.fingerprint)}`, 'Apply accepted rows') : ''}`, { url })
}

export async function fiixReviewPage(env: Bindings, actor: Actor, url: URL, id: string) {
  const review = await fiixReview(env, actor, id)
  return page(env, 'Fiix import review', actor, h`${backLink(path, 'Fiix import journal')}<h1>Fiix import review</h1>
    <p>${review.filename}</p>
    ${review.sha256 ? h`<p><a href="${path}/${id}/source.csv">Download original CSV</a></p><p>SHA-256 <code>${review.sha256}</code></p>` : ''}
    ${review.blockers.length ? card('Records blocking undo', table(['Asset tag', 'Reason'], review.blockers.map(item => [item.tag ?? '—', item.reason]), 'Fiix undo blockers', { wrap: [0, 1] })) : ''}
    ${review.attention?.length ? card('Fields to review', attentionTable(review.attention)) : ''}
    ${review.rejected.length ? card('Rejected rows', rejectedTable(review.rejected)) : ''}`, { url })
}
