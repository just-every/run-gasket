// Record only an archive operation that the pinned adapter completed successfully.
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { RerError } from '@runeditrun/rer/errors'
import { parseJsonc } from '@runeditrun/rer/jsonc'
import { fileRecords } from '@runeditrun/rer/modules/portability/files'
import { tombstone } from '@runeditrun/rer/modules/portability/journal'

async function verifiedManifest(path) {
  let manifest
  for await (const record of fileRecords(path)) if (record.kind === 'manifest') manifest = record
  return manifest
}

async function refuseOlderArchive(path, journal) {
  // Keep the shared adapter's archive diagnostics and its checks during restore.
  const [source, later] = await Promise.all([verifiedManifest(path), verifiedManifest(journal)]).catch(() => [])
  if (!source || !later || later.product !== source.product || later.sourceIdentity !== source.sourceIdentity || later.epoch <= source.epoch) return
  const checkpoint = await tombstone(source.sourceIdentity, 'rer_portability_state', { id: 1 })
  if (later.journal.includes(checkpoint)) throw new RerError('restore_refused',
    'Restore refused (erasure_epoch): the later archive records an erasure. Restore that archive or a newer one.', 4)
}

export function recoveryPortability(portability) {
  async function run(context, verb) {
    if (verb === 'import' && context.journal) await refuseOlderArchive(context.path, context.journal)
    const result = await portability[verb](context)
    // Legacy recovery keeps the pinned adapter's explicit unverified-metadata audit.
    if (context.legacyRecovery) return result
    const manifest = await verifiedManifest(context.path)
    const { getPlatformProxy } = createRequire(join(context.root, 'package.json'))('wrangler')
    // Use only data bindings, just as the pinned archive adapter does.
    const original = parseJsonc(await readFile(join(context.root, 'wrangler.jsonc'), 'utf8'))
    const path = join(context.root, '.wrangler', `gasket-recovery-${randomUUID()}.json`)
    await mkdir(join(context.root, '.wrangler'), { recursive: true })
    let proxy
    try {
      await writeFile(path, JSON.stringify(Object.fromEntries(['name','compatibility_date','compatibility_flags','d1_databases','r2_buckets'].filter(key => original[key] !== undefined).map(key => [key, original[key]]))), { mode: 0o600 })
      proxy = await getPlatformProxy({ configPath: path, persist: { path: join(context.root, '.wrangler/state/v3') }, remoteBindings: false })
      await proxy.env.DB.prepare('INSERT INTO gk_recovery_receipts(id,kind,recorded_at,recovery_point,content_hash,archive_hash,tables_json) VALUES(?,?,?,?,?,?,?)')
        .bind(randomUUID(), verb === 'export' ? 'backup' : 'restore', Date.now(), manifest.exportedAt, result.contentHash, result.archiveHash, JSON.stringify(result.tables)).run()
    } finally { await proxy?.dispose(); await rm(path, { force: true }) }
    return result
  }
  return { ...portability, export: context => run(context, 'export'), import: context => run(context, 'import') }
}
