import type { Bindings } from '../auth.server'
import { capabilitySql, requireCapability, type Actor } from './actor'
import { publishFirstRevision } from './checklists'
import { all, commit, guard, insist, newId, now, one, stmt } from './core'
import { checklistManualChoices, currentChecklistManual, readableDocumentRevision } from './documents'
import { checklistRepair, checklistRepairChoices, currentChecklistRepair } from './history'
import type { Input } from './input'

type Excerpt = { at: string; text: string }
type Candidate = { text: string; citations: { source: 'manual' | 'repair'; at: string }[] }
type Evidence = {
  manual: { title: string; revision: number; excerpts: Excerpt[] }
  repair: { title: string; number: number; excerpts: Excerpt[] }
  conflicts: { manual: number; repair: number }[]
  candidates: Candidate[]
}
type Draft = {
  id: string; asset_id: string; name: string; manual_revision_id: string; repair_id: string; repair_version: number
  evidence_json: string; published_revision_id: string | null; resolution: string | null
}

function requireLead(actor: Actor) {
  insist(!actor.service, 'forbidden', 403)
  requireCapability(actor, 'register.manage')
}

const activeAsset = 'SELECT 1 FROM gk_assets WHERE id=? AND retired_at IS NULL'

export async function checklistDrafts(env: Bindings, actor: Actor, asset: string) {
  requireLead(actor)
  const record = await one<{ tag: string; name: string; retired_at: number | null }>(env, 'SELECT tag,name,retired_at FROM gk_assets WHERE id=?', asset)
  insist(record, 'asset_not_found', 404)
  const [manuals, repairs, drafts] = await Promise.all([
    checklistManualChoices(env, actor, asset), checklistRepairChoices(env, asset),
    all<Pick<Draft, 'id' | 'name' | 'published_revision_id'>>(env, 'SELECT id,name,published_revision_id FROM gk_checklist_drafts WHERE asset_id=? ORDER BY created_at DESC,rowid DESC LIMIT 50', asset),
  ])
  return { asset: record, manuals, repairs, drafts }
}

function excerpts(text: string, label: string, limit: number, preferSteps = false): Excerpt[] {
  const steps: { index: number; text: string }[] = [], context: typeof steps = []
  for (const [index, line] of text.split(/\r\n|[\n\r\f]/).entries()) {
    const value = line.trim()
    if (!value) continue
    const snippet = value.length > 300 ? `${value.slice(0, 300)}…` : value
    if (preferSteps && directive.test(stepText(snippet))) steps.push({ index, text: snippet })
    else if (context.length < limit) context.push({ index, text: snippet })
    if (steps.length === limit || (!preferSteps && context.length === limit)) break
  }
  return [...steps, ...context.slice(0, limit - steps.length)]
    .sort((a, b) => a.index - b.index)
    .map(({ index, text }) => ({ at: `${label} ${index + 1}`, text }))
}

const ignoredWords = new Set(['an', 'at', 'do', 'in', 'of', 'on', 'to', 'the', 'and', 'for', 'with', 'from', 'then', 'before', 'after', 'never', 'always', 'not', 'only', 'must'])
const words = (text: string) => new Set((text.match(/[a-z]{2,}/g) ?? []).filter(word => !ignoredWords.has(word)))
const stepText = (text: string) => text.replace(/^(?:[-*•]|\d+[.)])\s+/, '')
const stepKey = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]$/, '')
const directive = /^(?:(do not|never)\s+)?(adjust|check|clean|close|confirm|inspect|install|isolate|lubricate|loosen|measure|open|record|remove|replace|set|test|tighten|use|verify)\b\s*(.*)/i
const opposingActions = new Set(['close:open', 'install:remove', 'loosen:tighten'])

function candidateSteps(manual: Excerpt[], repair: Excerpt[]) {
  const candidates = new Map<string, Candidate>()
  for (const [source, lines] of [['manual', manual], ['repair', repair]] as const) {
    for (const line of lines) {
      const text = stepText(line.text)
      if (!directive.test(text)) continue
      const key = stepKey(text)
      const candidate = candidates.get(key) ?? { text, citations: [] }
      candidate.citations.push({ source, at: line.at })
      candidates.set(key, candidate)
    }
  }
  return [...candidates.values()]
}

function comparable(excerpt: Excerpt) {
  const text = stepKey(stepText(excerpt.text))
  const [, negation, action, target] = text.match(directive) ?? []
  return { text, terms: words(text), action, negated: Boolean(negation), target: target?.replace(/^(?:the|a|an) /, '') }
}

/** Flag differences on a shared topic and opposing instructions on the same target for human review. */
function possibleConflicts(manual: Excerpt[], repair: Excerpt[]) {
  const repairLines = repair.map(comparable)
  return manual.map(comparable).flatMap((line, index) => {
    return repairLines.flatMap((other, candidate) => {
      if (line.text === other.text) return []
      const shared = [...line.terms].filter(word => other.terms.has(word)).length
      const closest = Math.min(line.terms.size, other.terms.size)
      const opposing = line.target && line.target === other.target && (
        (line.action === other.action && line.negated !== other.negated) ||
        (!line.negated && !other.negated && opposingActions.has([line.action, other.action].sort().join(':')))
      )
      return opposing || (shared >= 2 && shared / closest >= 0.6) ? [{ manual: index, repair: candidate }] : []
    })
  })
}

function sourceState(actor: Actor, draft: Pick<Draft, 'asset_id' | 'manual_revision_id' | 'repair_id' | 'repair_version'>) {
  return [
    { sql: activeAsset, params: [draft.asset_id] },
    currentChecklistManual(actor, draft.asset_id, draft.manual_revision_id),
    currentChecklistRepair(draft.asset_id, draft.repair_id, draft.repair_version),
  ]
}

function writeGuards(env: Bindings, actor: Actor, sources: ReturnType<typeof sourceState>) {
  const permission = capabilitySql(actor.sessionId, 'register.manage')
  return [guard(env, 'precondition_failed', `${permission.sql} AND EXISTS(SELECT 1 FROM gk_sites WHERE id='primary' AND state='active')`, ...permission.params),
    ...sources.map(({ sql, params }) => guard(env, 'checklist_sources_changed', `EXISTS(${sql})`, ...params))]
}

export async function createChecklistDraft(env: Bindings, actor: Actor, input: Input) {
  requireLead(actor)
  const asset = input.text('asset', { max: 100 }), name = input.text('name', { max: 160 })
  const manualId = input.text('manualRevision', { max: 100 }), repairId = input.text('repair', { max: 100 })
  const current = currentChecklistManual(actor, asset, manualId)
  insist(await one(env, current.sql, ...current.params), 'checklist_manual_unavailable', 409)
  const manual = await readableDocumentRevision(env, actor, manualId)
  const repair = await checklistRepair(env, asset, repairId)
  let manualText: string
  try { manualText = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(manual.bytes)) } catch { insist(false, 'checklist_manual_unreadable') }
  insist(!manualText.includes('\0'), 'checklist_manual_unreadable')
  const manualExcerpts = excerpts(manualText, 'Line', 24, true)
  insist(manualExcerpts.length, 'checklist_manual_unreadable')
  const repairExcerpts = [
    ...excerpts(repair.description ?? '', 'Description line', 12),
    ...repair.results.flatMap(result => excerpts(result.note, `Step ${result.item + 1} note line`, 1)),
  ]
  if (!repairExcerpts.length) repairExcerpts.push({ at: 'Title', text: repair.title })
  const evidence: Evidence = {
    manual: { title: manual.title, revision: manual.revision, excerpts: manualExcerpts },
    repair: { title: repair.title, number: repair.number, excerpts: repairExcerpts },
    conflicts: possibleConflicts(manualExcerpts, repairExcerpts),
    candidates: candidateSteps(manualExcerpts, repairExcerpts),
  }
  const id = newId()
  const sources = sourceState(actor, { asset_id: asset, manual_revision_id: manualId, repair_id: repairId, repair_version: repair.version })
  await commit(env, [...writeGuards(env, actor, sources), stmt(env, `INSERT INTO gk_checklist_drafts
    (id,asset_id,name,manual_revision_id,repair_id,repair_version,evidence_json,created_at) VALUES (?,?,?,?,?,?,?,?)`,
  id, asset, name, manualId, repairId, repair.version, JSON.stringify(evidence), now())],
  { actor: actor.id, action: 'checklist.draft', subject: id, detail: { asset, manualRevision: manualId, repair: repairId, repairVersion: repair.version } })
  return { id }
}

async function loadDraft(env: Bindings, actor: Actor, id: string) {
  requireLead(actor)
  const draft = await one<Draft>(env, 'SELECT * FROM gk_checklist_drafts WHERE id=?', id)
  insist(draft, 'checklist_draft_not_found', 404)
  return draft
}

export async function checklistDraft(env: Bindings, actor: Actor, id: string) {
  const { evidence_json, ...draft } = await loadDraft(env, actor, id)
  const matches = await Promise.all(sourceState(actor, draft).map(({ sql, params }) => one(env, sql, ...params)))
  const published = draft.published_revision_id && await one<{ checklist_id: string }>(env, 'SELECT checklist_id FROM gk_checklist_revisions WHERE id=?', draft.published_revision_id)
  return { ...draft, evidence: JSON.parse(evidence_json) as Evidence, stale: matches.some(match => !match), checklist: published ? published.checklist_id : null }
}

export async function publishChecklistDraft(env: Bindings, actor: Actor, input: Input) {
  requireLead(actor)
  const draft = await loadDraft(env, actor, input.text('draft', { max: 100 }))
  insist(!draft.published_revision_id, 'checklist_draft_published', 409)
  insist(input.flag('reviewed'), 'checklist_review_required', 409)
  const { conflicts } = JSON.parse(draft.evidence_json) as Evidence
  const resolution = input.text('resolution', { max: 1000, optional: true })
  insist(!conflicts.length || resolution, 'checklist_conflict_resolution_required', 409)
  return publishFirstRevision(env, actor, input, {
    draft: draft.id, name: draft.name, resolution,
    preconditions: [
      guard(env, 'checklist_draft_published', 'EXISTS(SELECT 1 FROM gk_checklist_drafts WHERE id=? AND published_revision_id IS NULL)', draft.id),
      ...writeGuards(env, actor, sourceState(actor, draft)),
    ],
    link: revision => stmt(env, 'UPDATE gk_checklist_drafts SET published_revision_id=?,resolution=? WHERE id=?', revision, resolution || null, draft.id),
  })
}
