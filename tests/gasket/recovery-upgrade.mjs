// Start the recovery drill on the schema before installation grants and
// revocations. Apply the remaining real migrations to that initialized site.
import assert from 'node:assert/strict'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { harness } from './harness.mjs'

export async function initializeBeforeUpgrade(source) {
  const additions = ['0140_agent_installer_grants.sql', '0141_agent_access_revocations.sql']
  const migration = name => join(source.root, 'migrations/core', name)
  for (const name of additions) await rename(migration(name), join(source.root, name))
  await source.migrate()
  const before = await harness({ installation: source })
  let owner, member, operator
  try {
    owner = await before.owner()
    await before.api('site.configure', owner, { name: 'Recovery estate', timezone: 'UTC' })
    member = (await before.api('me', owner)).id
    operator = (await (await before.raw('/auth/session', { cookie: owner })).json()).operator.id
    const db = await before.database()
    assert.equal(await db.prepare("SELECT count(*) n FROM sqlite_master WHERE name IN ('agent_door_installer_grants','agent_door_access_revocations')").first('n'), 0)
  } finally { await before.close() }
  for (const name of additions) await rename(join(source.root, name), migration(name))
  await source.migrate()
  return { vars: before.vars, owner, member, operator }
}

export async function verifyUpgrade(h, { owner, member, operator }) {
  assert.equal((await h.api('me', owner)).id, member)
  const session = await (await h.raw('/auth/session', { cookie: owner })).json()
  assert.deepEqual([session.operator.id, session.operator.role, session.operator.status], [operator, 'owner', 'active'])
  const db = await h.database()
  assert.equal(await db.prepare('SELECT completed_by FROM oa_first_run WHERE singleton=1').first('completed_by'), operator)
  assert.equal(await db.prepare('SELECT name FROM gk_site WHERE singleton=1').first('name'), 'Recovery estate')
  console.log('Applied installation grant and revocation migrations, retained setup, owner session, member and site')

  // Only the denial may travel with an archive. The synthetic source grant
  // has no usable credential and belongs solely to this installation.
  const expiry = Math.floor(Date.now() / 1000) + 7200
  await db.prepare(`INSERT INTO agent_door_access_revocations
    VALUES ('https://issuer.invalid','https://origin.invalid','business','installation','denied',?)`).bind(expiry).run()
  await db.prepare(`INSERT INTO agent_door_installer_grants
    (id,token_hash,request_jti,kid,agent,agent_name,job,scopes,sponsor,issued_at,expires_at)
    VALUES ('local','synthetic-grant','request','issuer','assistant','Assistant','job','[]',?,?,?)`)
    .bind(operator, Date.now(), expiry * 1000).run()
  return expiry
}

export async function verifyRestoredOwner(h, cookie, { operator, member }, expiry) {
  const session = await (await h.raw('/auth/session', { cookie })).json()
  assert.deepEqual([session.operator.id, session.operator.role, session.operator.status], [operator, 'owner', 'active'])
  assert.equal((await h.api('me', cookie)).id, member)
  const db = await h.database()
  assert.equal(await db.prepare('SELECT count(*) n FROM agent_door_installer_grants').first('n'), 0)
  assert.equal(await db.prepare(`SELECT token_exp FROM agent_door_access_revocations
    WHERE issuer='https://issuer.invalid' AND origin='https://origin.invalid'
    AND business='business' AND installation_id='installation' AND token_id='denied'`).first('token_exp'), expiry)
  console.log('Restored original owner, member identity and unexpired denial without installer authority')
}
