// Online text for fixed pairs and current team members.
import type { Bindings } from '../auth.server'
import { HUMAN_ROLES, humanMemberSql, humanSessionSql, type Actor } from './actor'
import { all, commit, guard, insist, newId, now, one, stmt } from './core'
import type { Input } from './input'

export interface Message { id: string; seq: number; author_id: string; author: string; body: string; created_at: number }
interface ConversationIdentity { id: string; created_at: number; person_id: string | null; person: string | null; team_id: string | null; team: string | null }
interface ConversationHead extends ConversationIdentity { canSend: number; read_seq: number }
interface ConversationSummary extends ConversationIdentity { messages: number; unread: number; last_at: number | null }

async function admit(env: Bindings, actor: Actor) {
  insist(!actor.service && HUMAN_ROLES.includes(actor.role), 'forbidden', 403)
  const authority = humanSessionSql(actor)
  insist(await one(env, `SELECT 1 WHERE ${authority.sql}`, ...authority.params), 'access_ended', 403)
  return authority
}
const conversationScope = `FROM gk_message_threads c CROSS JOIN (SELECT ? AS id) viewer
  LEFT JOIN gk_members m ON m.id=CASE WHEN c.member_low=viewer.id THEN c.member_high ELSE c.member_low END
  LEFT JOIN gk_team_members tm ON tm.team_id=c.team_id AND tm.member_id=viewer.id`
const participant = "c.site_id='primary' AND (viewer.id IN (c.member_low,c.member_high) OR tm.member_id IS NOT NULL)"
const canSend = `(c.team_id IS NOT NULL OR (${humanMemberSql('m')}))`
const messageAfter = 'COALESCE(tm.message_after_seq,0)'
const identity = 'c.id,c.created_at,m.id AS person_id,m.name AS person,c.team_id,c.team'
const threadKey = (alias: 'x' | 'r') => `${alias}.conversation_id=COALESCE(c.team_id,c.id) AND ${alias}.is_team=(c.team_id IS NOT NULL)`
const reads = `LEFT JOIN gk_thread_reads r ON ${threadKey('r')} AND r.member_id=viewer.id AND r.read_seq>${messageAfter}`
const visibleMessages = `${threadKey('x')} AND x.seq>${messageAfter}`

export async function messagePeople(env: Bindings, actor: Actor) {
  const authority = await admit(env, actor)
  return all<{ id: string; name: string; role: string }>(env, `SELECT m.id,m.name,m.role FROM gk_members m WHERE m.id<>? AND ${humanMemberSql('m')} AND ${authority.sql} ORDER BY m.name,m.id`, actor.id, ...authority.params)
}

export async function conversations(env: Bindings, actor: Actor) {
  const authority = await admit(env, actor)
  return all<ConversationSummary>(env, `SELECT ${identity},
    (SELECT COUNT(*) FROM gk_thread_messages x WHERE ${visibleMessages}) AS messages,
    (SELECT COUNT(*) FROM gk_thread_messages x WHERE ${visibleMessages} AND x.author_id<>viewer.id AND x.seq>COALESCE(r.read_seq,0)) AS unread,
    (SELECT MAX(x.created_at) FROM gk_thread_messages x WHERE ${visibleMessages}) AS last_at
    ${conversationScope} ${reads}
    WHERE ${participant} AND ${authority.sql} ORDER BY COALESCE(last_at,c.created_at) DESC,c.id`, actor.id, ...authority.params)
}

export async function conversation(env: Bindings, actor: Actor, id: string) {
  const authority = await admit(env, actor)
  const where = `WHERE c.id=? AND ${participant} AND ${authority.sql}`
  const params = [actor.id, id, ...authority.params]
  const [header, contents] = await env.DB.batch<ConversationHead | Message>([
    stmt(env, `SELECT ${identity},${canSend} AS canSend,COALESCE(r.read_seq,0) AS read_seq
      ${conversationScope} ${reads} ${where}`, ...params),
    stmt(env, `SELECT x.id,x.seq,x.author_id,x.author_name AS author,x.body,x.created_at
      ${conversationScope} JOIN gk_thread_messages x ON ${visibleMessages} ${where} ORDER BY x.seq`, ...params),
  ])
  const row = header.results[0] as ConversationHead | undefined
  insist(row, 'conversation_not_found', 404)
  const messages = (contents.results as Message[]).map(message => ({ ...message, unread: message.author_id !== actor.id && message.seq > row.read_seq }))
  return { ...row, canSend: Boolean(row.canSend), messages, unread: messages.filter(message => message.unread).length }
}

async function conversationAccess(env: Bindings, actor: Actor, id: string, authority: ReturnType<typeof humanSessionSql>) {
  const current = await one<{ canSend: number; team_id: string | null; message_after_seq: number }>(env, `SELECT ${canSend} AS canSend,c.team_id,
    ${messageAfter} AS message_after_seq ${conversationScope} WHERE c.id=? AND ${participant} AND ${authority.sql}`,
  actor.id, id, ...authority.params)
  insist(current, 'conversation_not_found', 404)
  return current
}

const directStorage = { messages: 'gk_messages', reads: 'gk_message_reads', key: 'conversation_id' }
const teamStorage = { messages: 'gk_team_messages', reads: 'gk_team_message_reads', key: 'team_id' }

export async function startConversation(env: Bindings, actor: Actor, input: Input) {
  const authority = await admit(env, actor)
  input.only(['member', 'returnTo'])
  const member = input.text('member', { max: 100 })
  insist(member !== actor.id, 'choose_another_person')
  insist(await one(env, `SELECT 1 FROM gk_members m WHERE m.id=? AND ${humanMemberSql('m')}`, member), 'person_unavailable', 409)
  const [low, high] = [actor.id, member].sort(), id = newId(), at = now()
  await commit(env, [
    guard(env, 'access_ended', authority.sql, ...authority.params),
    guard(env, 'person_unavailable', `EXISTS(SELECT 1 FROM gk_members m WHERE m.id=? AND ${humanMemberSql('m')})`, member),
    stmt(env, `INSERT INTO gk_conversations(id,site_id,member_low,member_high,created_by,created_at) VALUES(?,'primary',?,?,?,?) ON CONFLICT(site_id,member_low,member_high) DO NOTHING`, id, low, high, actor.id, at),
    stmt(env, `INSERT INTO gk_audit(at,actor,role,action,subject,detail) SELECT ?,?,m.role,'conversation.start',c.id,? FROM gk_conversations c JOIN gk_members m ON m.id=? WHERE c.id=?`, at, actor.id, JSON.stringify({ siteId: 'primary' }), actor.id, id),
  ], [])
  return { id: (await one(env, 'SELECT id FROM gk_conversations WHERE member_low=? AND member_high=?', low, high)).id }
}

export async function sendMessage(env: Bindings, actor: Actor, input: Input) {
  const authority = await admit(env, actor)
  input.only(['conversation', 'submissionKey', 'body', 'returnTo'])
  const id = input.text('conversation', { max: 100 }), key = input.text('submissionKey', { max: 100 })
  insist(/^[a-zA-Z0-9-]{16,100}$/.test(key), 'invalid_submission_key')
  const body = input.text('body', { max: 2000 }).replace(/\r\n?/g, '\n')
  const current = await conversationAccess(env, actor, id, authority)
  insist(current.canSend, 'person_unavailable', 409)
  const storage = current.team_id ? teamStorage : directStorage
  const storedId = current.team_id ?? id
  const message = newId(), at = now()
  await commit(env, [
    guard(env, 'access_ended', authority.sql, ...authority.params),
    guard(env, 'conversation_unavailable', `EXISTS(SELECT 1 ${conversationScope} WHERE c.id=? AND ${participant} AND ${canSend} AND ${messageAfter}=?)`, actor.id, id, current.message_after_seq),
    guard(env, 'submission_changed', 'NOT EXISTS(SELECT 1 FROM gk_thread_messages WHERE author_id=? AND submission_key=? AND (is_team<>? OR conversation_id<>? OR body<>? OR seq<=?))',
      actor.id, key, Number(Boolean(current.team_id)), storedId, body, current.message_after_seq),
    stmt(env, `INSERT INTO ${storage.messages}(id,${storage.key},author_id,author_name,submission_key,body,created_at)
      SELECT ?,?,?,m.name,?,?,? FROM gk_members m WHERE m.id=? ON CONFLICT(author_id,submission_key) DO NOTHING`, message, storedId, actor.id, key, body, at, actor.id),
    stmt(env, `INSERT INTO gk_audit(at,actor,role,action,subject,detail) SELECT ?,?,m.role,'message.send',?,? FROM ${storage.messages} x JOIN gk_members m ON m.id=x.author_id WHERE x.id=?`,
      at, actor.id, id, JSON.stringify({ siteId: 'primary', message }), message),
  ], [])
  const sent = await one<Message>(env, `SELECT id,seq,author_id,author_name AS author,body,created_at FROM ${storage.messages} WHERE author_id=? AND submission_key=?`, actor.id, key)
  insist(sent, 'message_not_found', 409)
  return { id, message: sent, replayed: sent.id !== message }
}

export async function readConversation(env: Bindings, actor: Actor, input: Input) {
  const authority = await admit(env, actor)
  input.only(['conversation', 'through', 'returnTo'])
  const id = input.text('conversation', { max: 100 }), through = input.integer('through', { max: Number.MAX_SAFE_INTEGER })!
  const current = await conversationAccess(env, actor, id, authority)
  const storage = current.team_id ? teamStorage : directStorage
  const storedId = current.team_id ?? id
  await commit(env, [
    guard(env, 'access_ended', authority.sql, ...authority.params),
    guard(env, 'conversation_unavailable', `EXISTS(SELECT 1 ${conversationScope} WHERE c.id=? AND ${participant} AND ${messageAfter}=?)`, actor.id, id, current.message_after_seq),
    guard(env, 'invalid_read_marker', `?=0 OR EXISTS(SELECT 1 FROM ${storage.messages} WHERE ${storage.key}=? AND seq=? AND seq>?)`, through, storedId, through, current.message_after_seq),
    stmt(env, `INSERT INTO ${storage.reads}(${storage.key},member_id,read_seq,read_at) VALUES(?,?,?,?)
      ON CONFLICT(${storage.key},member_id) DO UPDATE SET read_seq=MAX(read_seq,excluded.read_seq),read_at=excluded.read_at`, storedId, actor.id, through, now()),
  ], { actor: actor.id, action: 'conversation.read', subject: id, detail: { siteId: 'primary', through } })
  return { id }
}
