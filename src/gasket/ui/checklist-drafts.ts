import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { checklistDraft, checklistDrafts } from '../checklist-drafts'
import { area, backLink, card, field, form, h, hidden, select, tag, woNumber } from './html'
import { page } from './shell'

export async function checklistDraftsPage(env: Bindings, actor: Actor, assetId: string, url: URL) {
  const { asset, manuals, repairs, drafts } = await checklistDrafts(env, actor, assetId)
  const prepare = asset.retired_at ? h`<p>This asset is retired.</p>` : manuals.length && repairs.length
    ? form('checklist.draft', '/app/checklist-drafts/{id}', h`${hidden('asset', assetId)}${field('Checklist name', 'name')}
      ${select('Approved text manual', 'manualRevision', manuals.map(manual => ({ value: manual.id, label: `${manual.title} · revision ${manual.revision}` })), '', { blank: 'Choose a manual' })}
      ${select('Closed repair', 'repair', repairs.map(repair => ({ value: repair.id, label: `${woNumber(repair.number)} · ${repair.title} · version ${repair.version}` })), '', { blank: 'Choose a repair' })}`, 'Draft checklist')
    : h`<p>Add an approved, unexpired UTF-8 text manual and close a corrective work order for this asset to start a draft.</p>`
  return page(env, 'Checklist drafts', actor, h`${backLink(`/app/assets/${assetId}`, 'Back to asset')}
    <h1>Checklist drafts</h1><p class="gk-lede">${asset.tag} · ${asset.name}</p>
    ${card('Draft from sources', prepare)}
    ${drafts.length ? card('Recent drafts', h`<ul>${drafts.map(draft => h`<li><a href="/app/checklist-drafts/${draft.id}">${draft.name}</a> ${tag(draft.published_revision_id ? 'Published' : 'Draft')}</li>`)}</ul>`) : ''}`, { url })
}

export async function checklistDraftPage(env: Bindings, actor: Actor, id: string, url: URL) {
  const draft = await checklistDraft(env, actor, id)
  const { manual, repair, conflicts, candidates } = draft.evidence
  const back = `/app/assets/${draft.asset_id}/checklist-drafts`
  const manualLink = h`<a href="/app/documents/${draft.manual_revision_id}">${manual.title} · revision ${manual.revision}</a>`
  const repairLink = h`<a href="/app/work/${draft.repair_id}">Open work order ${woNumber(repair.number)}</a>`
  const list = (excerpts: typeof manual.excerpts) => h`<ul class="gk-plain-list">${excerpts.map(excerpt => h`<li><span class="gk-sub">${excerpt.at}</span>${excerpt.text}</li>`)}</ul>`
  const comparison = conflicts.length ? h`<p>Compare these passages and record how you resolved the differences.</p><ul>${conflicts.map(pair => h`<li><strong>Manual ${manual.excerpts[pair.manual].at.toLowerCase()}</strong> ${manual.excerpts[pair.manual].text}<br><strong>Repair ${repair.excerpts[pair.repair].at.toLowerCase()}</strong> ${repair.excerpts[pair.repair].text}</li>`)}</ul>`
    : h`<p>No possible conflicts were flagged. Check the original sources for differences the comparison may have missed.</p>`
  const review = draft.checklist ? h`<p><a href="/app/checklists/${draft.checklist}">Open published checklist</a></p>${draft.resolution ? h`<p>${draft.resolution}</p>` : ''}`
    : draft.stale ? h`<p role="alert">The asset or its sources changed. <a href="${back}">Start a fresh draft</a> and review the current sources.</p>`
      : form('checklist.publishDraft', '/app/checklists/{id}', h`${hidden('draft', id)}
        ${area('Reviewed steps, one per line', 'items', { hint: 'Use the candidate steps and source links above to write the final checklist.' })}
        ${conflicts.length ? area('How you resolved the flagged differences', 'resolution') : ''}
        <label class="gk-check"><input type="checkbox" name="reviewed" value="yes" required> I reviewed these source revisions and approve the final steps.</label>`, 'Publish reviewed checklist')
  return page(env, draft.name, actor, h`${backLink(back, 'Checklist drafts')}<h1>${draft.name}</h1>
    ${card('Candidate checklist steps', candidates.length ? h`<ol>${candidates.map(candidate => h`<li>${candidate.text}<span class="gk-sub">${candidate.citations.map(citation => `${citation.source === 'manual' ? 'Manual' : 'Repair'} ${citation.at.toLowerCase()}`).join(' · ')}</span></li>`)}</ol>` : h`<p>No checklist steps were extracted. Use the cited excerpts to write the steps during review.</p>`)}
    ${card('Manual excerpts', h`<p>${manualLink}</p>${list(manual.excerpts)}`)}
    ${card('Prior repair excerpts', h`<p>${repair.title} · cited version ${draft.repair_version}</p>${list(repair.excerpts)}<p>${repairLink}</p>`)}
    ${card('Possible conflicts', comparison)}
    ${card(draft.checklist ? 'Publication' : 'Review and publish', h`<p class="gk-muted">This draft uses a limited set of excerpts. Check the full sources before publishing.</p>${review}`)}`, { url })
}
