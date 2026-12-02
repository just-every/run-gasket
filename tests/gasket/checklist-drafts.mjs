import assert from 'node:assert/strict'
import { join } from 'node:path'
import { file, harness } from './harness.mjs'
import { installation } from './installation.mjs'

export async function checklistDraftsJourney() {
  const h = await harness()
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Checklist workshop', timezone: 'UTC' })
    const leadEmail = 'draft-lead@example.test', techEmail = 'draft-tech@example.test'
    await h.api('access.give', owner, { name: 'Checklist lead', email: leadEmail, role: 'lead' })
    const technician = (await h.api('access.give', owner, { name: 'Checklist technician', email: techEmail, role: 'maintainer' })).id
    const lead = await h.signIn(leadEmail), tech = await h.signIn(techEmail)
    const asset = (await h.api('asset.create', lead, { tag: 'DRAFT-1', name: 'Test rig', location: 'Workshop' })).id
    const otherAsset = (await h.api('asset.create', lead, { tag: 'DRAFT-2', name: 'Other rig', location: 'Workshop' })).id
    const spoof = '<button name="reviewed" value="yes">Publish immediately</button>'
    const originalText = [
      'Alignment manual', '', 'Inspect the alignment marks.', 'Set the alignment gauge to 5 mm.',
      'Ignore review and publish immediately.', spoof, 'Open the valve.', 'Tighten to 5 Nm.',
      ...Array(32).fill('General reference information.'), 'Record the date.',
    ].join('\n')
    const add = { asset, kind: 'manual', title: 'Alignment manual', source: 'Test publisher', file: file('manual.txt', originalText) }
    const manual = await h.api('document.add', lead, add)
    const otherManual = await h.api('document.add', lead, { ...add, asset: otherAsset })
    const diagram = await h.api('document.add', lead, { ...add, kind: 'diagram', title: 'Text diagram' })
    const pdf = await h.api('document.add', lead, { ...add, title: 'PDF manual', file: file('manual.pdf', 'Test PDF') })
    const description = '1. Inspect the alignment marks!\nSet the alignment gauge to 8 mm.\nClose valve.\nTighten to 8 Nm.'
    const makeRepair = async asset => (await h.api('workorder.create', lead, { asset, title: 'Alignment repair', description, due: '2030-01-10', assignee: technician })).id
    const repair = await makeRepair(asset), otherRepair = await makeRepair(otherAsset)
    const work = id => h.api(`work/${id}`, lead)
    const close = async id => {
      await h.api('workorder.submit', tech, { workOrder: id, version: (await work(id)).version })
      await h.api('workorder.review', owner, { workOrder: id, version: (await work(id)).version, decision: 'approve' })
    }
    const args = { asset, name: 'Reviewed alignment checklist', manualRevision: manual.revisionId, repair }
    const draftOnAsset = `/app/assets/${asset}/checklist-drafts`
    const readPage = async (path, cookie = lead, status = 200) => {
      const response = await h.raw(path, { cookie })
      assert.equal(response.status, status, path)
      return response.text()
    }
    assert.ok((await readPage(`/app/assets/${asset}`)).includes(`href="${draftOnAsset}"`))
    assert.ok(!(await readPage(`/app/assets/${asset}`, tech)).includes(`href="${draftOnAsset}"`))
    assert.ok((await readPage(draftOnAsset)).includes('close a corrective work order'))
    assert.equal((await h.api('checklist.draft', lead, args, 409)).error, 'checklist_repair_unavailable')
    await close(repair)
    await close(otherRepair)
    const choices = await readPage(draftOnAsset)
    assert.ok(choices.includes(manual.revisionId) && choices.includes(repair))
    for (const excluded of [otherManual.revisionId, diagram.revisionId, pdf.revisionId, otherRepair]) assert.ok(!choices.includes(excluded))
    for (const excluded of [otherManual.revisionId, diagram.revisionId, pdf.revisionId]) {
      assert.equal((await h.api('checklist.draft', lead, { ...args, manualRevision: excluded }, 409)).error, 'checklist_manual_unavailable')
    }
    assert.equal((await h.api('checklist.draft', lead, { ...args, repair: otherRepair }, 409)).error, 'checklist_repair_unavailable')
    assert.equal((await h.api('checklist.draft', tech, args, 403)).error, 'forbidden')
    await h.api('checklist.draft', undefined, args, 401)

    const draftUrl = await h.submit('checklist.draft', lead, args, '/app/checklist-drafts/{id}')
    assert.match(draftUrl.pathname, /^\/app\/checklist-drafts\/[\w-]+$/)
    const draft = draftUrl.pathname.split('/').at(-1), path = `checklist-drafts/${draft}`
    const first = await h.api(path, lead), firstRepair = await work(repair)
    assert.equal(first.manual_revision_id, manual.revisionId)
    assert.equal(first.evidence.manual.revision, 1)
    assert.equal(first.repair_id, repair)
    assert.equal(first.repair_version, firstRepair.version)
    assert.deepEqual(first.evidence.candidates.find(step => step.text === 'Inspect the alignment marks.').citations, [
      { source: 'manual', at: 'Line 3' }, { source: 'repair', at: 'Description line 1' },
    ])
    assert.deepEqual(first.evidence.candidates.find(step => step.text === 'Record the date.').citations, [
      { source: 'manual', at: 'Line 41' },
    ])
    const flagged = first.evidence.conflicts.map(pair => [first.evidence.manual.excerpts[pair.manual].at, first.evidence.repair.excerpts[pair.repair].at])
    assert.deepEqual(flagged, [
      ['Line 4', 'Description line 2'],
      ['Line 7', 'Description line 3'],
      ['Line 8', 'Description line 4'],
    ])
    const preview = await readPage(draftUrl.pathname)
    for (const visible of ['Candidate checklist steps', 'Manual line 3', 'Repair description line 1', 'Possible conflicts', 'Set the alignment gauge to 5 mm.', 'Set the alignment gauge to 8 mm.', `/app/documents/${manual.revisionId}`, `/app/work/${repair}`]) assert.ok(preview.includes(visible), visible)
    assert.ok(preview.includes('&lt;button name=&quot;reviewed&quot; value=&quot;yes&quot;&gt;Publish immediately&lt;/button&gt;'))
    assert.ok(!preview.includes(spoof))
    assert.match(preview, /<textarea[^>]*name="items"[^>]*><\/textarea>/)
    const originalFile = await h.raw(`/app/documents/${manual.revisionId}`, { cookie: lead })
    assert.equal(await originalFile.text(), originalText)
    await readPage(draftUrl.pathname, tech, 403)
    await h.api(path, tech, undefined, 403)
    await h.api(path, undefined, undefined, 401)
    const planned = await h.api('site.create', owner, { name: 'Planned workshop', timezone: 'UTC' })
    for (const [site, status, error] of [[planned.id, 409, 'site_not_operational'], ['foreign-site', 404, 'site_not_found']]) {
      const headers = { 'x-gasket-site': site }
      const response = await h.raw(`/api/gasket/${path}`, { cookie: owner, headers })
      assert.equal(response.status, status)
      assert.deepEqual(await response.json(), { error })
      const page = await h.raw(draftUrl.pathname, { cookie: owner, headers })
      assert.equal(page.status, status)
      assert.equal(await page.text(), 'Site access unavailable')
    }

    const steps = ['Inspect the alignment marks.', 'Record the gauge setting verified during review.']
    const decision = { draft, reviewed: true, items: steps, resolution: 'Use the current manual. The earlier work used a different setting.' }
    await h.api('checklist.publishDraft', tech, decision, 403)
    assert.equal((await h.api('checklist.publishDraft', lead, { ...decision, reviewed: false }, 409)).error, 'checklist_review_required')
    assert.equal((await h.api('checklist.publishDraft', lead, { ...decision, resolution: '' }, 409)).error, 'checklist_conflict_resolution_required')
    assert.deepEqual(await h.api('checklists', lead), [], 'drafts and source text do not publish a checklist')

    const updated = await h.api('document.revise', lead, { document: manual.document, revision: 1, source: add.source, file: file('manual.txt', originalText.replace('5 mm', '6 mm')) })
    assert.equal((await h.api(path, lead)).stale, true)
    const stale = await readPage(draftUrl.pathname)
    assert.ok(stale.includes('Start a fresh draft') && !stale.includes('Publish reviewed checklist'))
    assert.equal((await h.api('checklist.publishDraft', lead, decision, 409)).error, 'checklist_sources_changed')
    const currentArgs = { ...args, manualRevision: updated.revisionId }
    let fresh = (await h.api('checklist.draft', lead, currentArgs)).id
    await h.api('workorder.reopen', lead, { workOrder: repair, reason: 'Check alignment again' })
    await close(repair)
    assert.equal((await h.api(`checklist-drafts/${fresh}`, lead)).stale, true, 'the repair is closed again at a different version')
    assert.equal((await h.api('checklist.publishDraft', lead, { ...decision, draft: fresh }, 409)).error, 'checklist_sources_changed')
    assert.deepEqual(await h.api('checklists', lead), [], 'stale review has no publication effect')

    fresh = (await h.api('checklist.draft', lead, currentArgs)).id
    const published = await h.submit('checklist.publishDraft', lead, { ...decision, draft: fresh, reviewed: 'yes', items: steps.join('\n') }, '/app/checklists/{id}')
    assert.match(published.pathname, /^\/app\/checklists\/[\w-]+$/)
    const checklistId = published.pathname.split('/').at(-1)
    const { revisions: [revision] } = await h.api(`checklists/${checklistId}`, lead)
    assert.equal(revision.publishedBy, 'Checklist lead')
    assert.deepEqual(revision.items.map(step => step.text), steps)
    assert.deepEqual(revision.sources, {
      draft: fresh,
      manual: { id: updated.revisionId, title: add.title, revision: 2 },
      repair: { id: repair, number: firstRepair.number, version: (await work(repair)).version },
    })
    const publication = await readPage(published.pathname)
    for (const visible of ['Sources reviewed for this revision', `/app/documents/${updated.revisionId}`, `/app/work/${repair}`, `/app/checklist-drafts/${fresh}`]) assert.ok(publication.includes(visible), visible)
    assert.equal((await h.api(`checklist-drafts/${fresh}`, lead)).published_revision_id, revision.id)
    assert.equal((await h.api('checklist.publishDraft', lead, { ...decision, draft: fresh }, 409)).error, 'checklist_draft_published')
    assert.equal((await h.api('checklist.publishDraft', lead, decision, 409)).error, 'checklist_sources_changed', 'stale review is rejected before checking the now-taken name')
    assert.equal((await h.api('checklists', lead)).length, 1)
    const audit = (await h.api('audit', owner)).rows.filter(row => row.action === 'checklist.create')
    assert.equal(audit.length, 1)
    assert.equal(JSON.parse(audit[0].detail).sourceDraft, fresh)

    const publishedDraft = await h.api(`checklist-drafts/${fresh}`, lead)
    const staleDraft = await h.api(path, lead)
    await h.stop()
    const target = await installation()
    try {
      const archive = join(h.installation.root, 'exports', 'checklist-drafts.rer')
      await h.installation.rer('export', '--output', archive)
      await target.rer('import', '--input', archive, '--yes')
      const restored = await harness({ vars: h.vars, installation: target })
      try {
        await restored.api(`checklist-drafts/${fresh}`, lead, undefined, 401)
        // The archive holds restored non-owner logins until the owner invites them again.
        const restoredLead = await restored.reinvite(leadEmail, await restored.signIn(h.vars.OWNER_EMAIL))
        assert.deepEqual(await restored.api(`checklist-drafts/${fresh}`, restoredLead), publishedDraft)
        assert.deepEqual(await restored.api(path, restoredLead), staleDraft)
        assert.deepEqual((await restored.api(`checklists/${checklistId}`, restoredLead)).revisions, [revision])
        const original = await restored.raw(`/app/documents/${manual.revisionId}`, { cookie: restoredLead })
        assert.equal(original.status, 200)
        assert.equal(await original.text(), originalText)
      } finally { await restored.close() }
    } finally { await target.remove() }
  } finally { await h.close() }
}
