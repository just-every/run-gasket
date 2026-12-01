import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

/** Conformance preparation uses only current native doors; each phase receives fresh work. */
export default async function prepare({ request, origin, cookie, now, database }) {
  const api = async (path, body) => {
    const response = await request(new URL(`/api/gasket/${path}`, origin).href, { method: body === undefined ? 'GET' : 'POST',
      headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    assert.equal(response.status, 200, `reassignment fixture ${path}`)
    return response.json()
  }
  const owner = await api('me')
  const due = new Date(now - 10 * 86400000).toISOString().slice(0, 10)
  const work = await api('workorder.create', { location: 'Synthetic workshop', title: 'Synthetic overdue reassignment', due, unassigned: true })
  const proposal = await api('proposal.prepare', { kind: 'reassign', reasoning: 'Overdue inspection needs an accountable assignee.', payload: { workOrder: work.id, assignee: owner.id, note: 'Owner coordinates the next inspection.' } })
  const saved = (await api('proposals')).find(row => row.id === proposal.id)
  const asset = async label => (await api('asset.create', { tag: randomUUID(), name: label, location: 'Workshop', category: 'Compressor' })).id
  const subject = await asset('Synthetic interval subject'), peer = await asset('Synthetic interval peer')
  const checklist = (await api('checklist.create', { name: `Interval fixture ${randomUUID()}`, items: ['Check the bearing'] })).id
  const schedule = (await api('schedule.create', { asset: subject, checklist, title: 'Synthetic compressor PM', everyDays: 30, firstDue: due })).id
  for (const source of ['oem', 'legal', 'site']) await api('interval.limit', { schedule, source, revision: 0, minDays: 7, maxDays: 60, reference: `Synthetic ${source} limit` })
  const interval = await api('proposal.prepare', { kind: 'interval', reasoning: 'Inspect the bearing more often during follow-up.',
    payload: { schedule, everyDays: '14', from: due, to: due, peers: peer, rollbackPlan: 'Restore the prior 30-day interval after an independent decision.' } })
  // The general conformance harness approves as its owner. Stage a different native preparer.
  const email = 'interval-fixture-agent@example.test'
  const preparer = (await api('members')).find(member => member.email === email)
    ?? await api('access.give', { name: 'Synthetic interval fixture agent', email, role: 'agent' })
  const db = await database('DB')
  await db.prepare('UPDATE gk_proposals SET prepared_by=? WHERE id=?').bind(preparer.id, interval.id).run()
  return { values: {
    reassignment: { proposal: proposal.id, hash: proposal.hash, source: saved.source, workOrder: work.id },
    interval: { proposal: interval.id, hash: interval.hash, schedule },
  } }
}
