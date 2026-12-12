// A managed relay needs proof of the current mailbox. The released smoke
// client drives the emitted Worker. Only the synthetic relay is substituted.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { smokeMail } from '@runeditrun/rer/internal/cli/smoke-mail.mjs'
import { emittedWorker } from './emitted-worker.mjs'

const owner = 'owner@example.test'
const relay = 'https://relay.example.test/api/managed-mail/send'
const vars = {
  OWNER_EMAIL: owner, SESSION_SECRET: randomBytes(32).toString('hex'), SETUP_TOKEN: randomUUID(),
  RER_DEPLOY_FINGERPRINT: randomUUID(), RER_VERSION: { id: randomUUID() }, RER_DEPLOY_VERSION: 'fixture',
  MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relay,
}
const submissions = []
const worker = await emittedWorker(vars, { outbound: async request => {
  assert.equal(request.method, 'POST')
  assert.equal(request.url, relay)
  const message = await request.json()
  assert.equal(message.to, owner)
  submissions.push(message)
  return Response.json({ messageId: `<fixture-${submissions.length}@relay.invalid>` }, { status: 202 })
} })
const post = (path, body, cookie) => worker.request(path, {
  method: 'POST', redirect: 'manual', headers: { origin: worker.origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
  body: JSON.stringify(body),
})
let replay
const smoke = () => smokeMail({
  project: {}, options: {}, origin: worker.origin, local: { sessionSecret: vars.SESSION_SECRET },
  receipt: { worker: 'fixture', fingerprint: vars.RER_DEPLOY_FINGERPRINT, provider: { versionId: vars.RER_VERSION.id }, source: { version: vars.RER_DEPLOY_VERSION } },
  fetch: (url, init) => {
    if (init.method === 'POST') replay = () => worker.request(url.pathname, init)
    return worker.request(url.pathname, init)
  },
})
async function expectUnverified() {
  const { ran, status } = await smoke()
  assert.equal(ran, false)
  assert.equal(status, 'unverified')
}
try {
  assert.equal((await post('/auth/bootstrap', { token: vars.SETUP_TOKEN, displayName: 'Plant owner' })).status, 303)
  await expectUnverified()
  assert.equal(submissions.length, 0)

  assert.equal((await post('/auth/magic-link', { email: owner })).status, 202)
  assert.equal(submissions.length, 1)
  const link = new URL(submissions[0].text.match(/https?:\/\/\S+/)[0])
  assert.equal(link.origin + link.pathname, worker.origin + '/auth/confirm')
  const confirmed = await post(link.pathname, { token: link.searchParams.get('token') })
  assert.equal(confirmed.status, 303)
  const receipt = await smoke()
  assert.deepEqual([receipt.status, receipt.mode, receipt.providerMessageId], ['accepted', 'rer', '<fixture-2@relay.invalid>'])
  assert.equal((await replay()).status, 403)
  assert.equal(submissions[1].subject, 'Run Edit Run mail check')

  const cookie = confirmed.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
  for (const email of ['replacement@example.test', owner]) {
    assert.equal((await post('/auth/email', { email }, cookie)).status, 200)
    await expectUnverified()
    assert.equal(submissions.length, 2)
  }
  console.log('Managed owner mail proof passed: native confirmation, receipt, replay refusal and mailbox invalidation')
} finally {
  await worker.close()
}
