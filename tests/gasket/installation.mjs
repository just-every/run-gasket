// A local installation as `rer` sees one: a scratch copy of this checkout's tracked
// files (sharing its node_modules) whose .wrangler/state holds the D1 that the
// emitted Worker runs on. GAS-11 exports one with `rer export` and restores the
// archive into an empty one with `rer import`.
import { execFile } from 'node:child_process'
import { rmSync } from 'node:fs'
import { copyFile, cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify, stripVTControlCharacters } from 'node:util'

const checkout = fileURLToPath(new URL('../../', import.meta.url))
const exec = promisify(execFile)
const state = '.wrangler/state'
// The scratch installation is its own root: a parent rer operation's lock token (rer verify passes one down) names this checkout, not it.
const { RER_LOCAL_OPERATION: _parent, ...environment } = process.env
const run = async (command, args, cwd, describeFailure) => {
  try {
    return (await exec(command, args, { cwd, maxBuffer: 16 * 1024 * 1024, env: { ...environment, CI: 'true', WRANGLER_SEND_METRICS: 'false' } })).stdout
  } catch (error) {
    const invocation = [command, ...args].join(' ')
    const output = [error.stdout, error.stderr].filter(Boolean).join('\n')
    const message = [describeFailure?.(error), `${invocation} failed:`, output || error.message].filter(Boolean).join('\n')
    throw new Error(message)
  }
}

function describeMigrationFailure({ stdout = '', stderr = '' }) {
  // Miniflare reports early workerd exits in its own words, and a failed spawn
  // can surface as a Node error with workerd's control pipe in the spawn args.
  if (/Workers runtime failed to start|ERR_RUNTIME_FAILURE|Runtime stderr:|ERR_ADDRESS_IN_USE|syscall: 'spawn [^']+'[\s\S]*?'--control-fd=3'/i.test(stderr)) {
    return 'workerd failed to start while Wrangler was preparing local D1.'
  }
  // Wrangler can exit with an opaque D1 error before it marks the migration
  // failed. The last progress table still shows which file was next.
  const progress = stripVTControlCharacters(stdout)
  const table = progress.slice(progress.lastIndexOf('┌'))
  const next = table.match(/^│ *([^│]+?\.sql) *│ *(?:🕒|❌|$)/m)?.[1]
  return next ? `Local D1 migration failed (next migration: ${next}).` : 'Local D1 migration failed.'
}

/** An empty installation; `migrate()` gives it the schema the way `rer` does, `rer(...)` runs a rer command in it. */
export async function installation() {
  const root = await mkdtemp(join(tmpdir(), 'gasket-installation-'))
  for (const file of (await run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], checkout)).split('\0').filter(Boolean)) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await copyFile(join(checkout, file), join(root, file)).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
  await symlink(join(checkout, 'node_modules'), join(root, 'node_modules'))
  return {
    root,
    migrate: () => run(join(checkout, 'node_modules/.bin/wrangler'),
      ['d1', 'migrations', 'apply', 'foundation', '--local', '--persist-to', state, '--config', 'wrangler.jsonc'],
      root, describeMigrationFailure),
    rer: (...args) => run(join(checkout, 'node_modules/.bin/rer'), [...args, '--cwd', root, '--non-interactive'], root),
    remove: () => rm(root, { recursive: true, force: true }),
  }
}

let baseline
async function migratedBaseline() {
  const clean = await installation()
  // The baseline only ever sees the migration command. Each journey gets its
  // own copy before starting a Worker, including journeys with two companies.
  process.once('exit', () => rmSync(clean.root, { recursive: true, force: true }))
  await clean.migrate()
  return join(clean.root, state)
}

export async function migratedInstallation() {
  const source = await (baseline ??= migratedBaseline())
  const target = await installation()
  try {
    await cp(source, join(target.root, state), { recursive: true })
    return target
  } catch (error) {
    await target.remove()
    throw error
  }
}
