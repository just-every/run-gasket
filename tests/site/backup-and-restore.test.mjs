import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const guide = readFileSync(new URL('../../docs/backup-and-restore.md', import.meta.url), 'utf8')
const examples = [...guide.matchAll(/^ *```sh\n([\s\S]*?)^ *```$/gm)].map(([, body]) => body)
const backup = examples.find(body => body.includes('rer export '))
const restore = examples.find(body => body.includes('rer import ') && body.includes('rer setup '))
const recovery = examples.find(body => body.includes('--journal '))

// Inject refusals at the CLI boundary. Run the guide's shell code and actual
// journal staging/cleanup, without changing any installation or real archive.
function runExample(t, example, { fail = '', stageFailure = false, existingJournal = false } = {}) {
  assert.ok(example, 'the guide includes a runnable example')
  const cwd = mkdtempSync(join(tmpdir(), 'gasket-recovery-guide-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  if (existingJournal) {
    mkdirSync(join(cwd, '.rer/local/recovery'), { recursive: true })
    writeFileSync(join(cwd, '.rer/local/recovery/later.rer'), 'previous archive')
  }
  writeFileSync(join(cwd, 'damaged.rer'), 'later archive')
  const script = `
    rer() {
      printf '%s\n' "$*" >> commands
      if [ "$1" = import ] && [ "$4" = --journal ]; then
        cmp -s "$DAMAGED_ARCHIVE" "$5" || return 99
      fi
      if [ "$*" = "$FAILED_COMMAND" ] || [ "$1" = "$FAILED_COMMAND" ]; then return 41; fi
    }
    mkdir() {
      case "$*" in *" $HOME/gasket-backups") return 0 ;; esac
      command mkdir "$@"
    }
    if [ "$STAGE_FAILURE" = true ]; then
      install() { printf '%s' partial > "$4"; return 42; }
    fi
    ${example}
  `
  const result = spawnSync('sh', ['-c', script], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      ARCHIVE: join(cwd, 'good.rer'),
      DAMAGED_ARCHIVE: join(cwd, 'damaged.rer'),
      FAILED_COMMAND: fail,
      STAGE_FAILURE: String(stageFailure),
    },
  })
  assert.ifError(result.error)
  const commands = readFileSync(join(cwd, 'commands'), 'utf8').trim().split('\n')
  return { result, commands, cwd }
}

test('backup reports a refused stop or export', t => {
  for (const fail of ['dev --stop', 'export']) {
    const { result, commands } = runExample(t, backup, { fail })
    assert.equal(result.status, 41, `${fail} must stay visible to the caller`)
    assert.equal(commands.length, fail === 'export' ? 2 : 1)
  }
})

test('restore stops after a refused import or setup', t => {
  for (const [fail, expected] of [['import', ['install', 'import']], ['setup', ['install', 'import', 'setup']]]) {
    const { result, commands } = runExample(t, restore, { fail })
    assert.equal(result.status, 41)
    assert.deepEqual(commands.map(command => command.split(' ')[0]), expected)
  }
})

test('a failed dependency install cannot start recovery', t => {
  const { result, commands } = runExample(t, recovery, { fail: 'install' })
  assert.equal(result.status, 41)
  assert.deepEqual(commands, ['install'])
})

test('a refused import leaves an earlier staged journal intact', t => {
  const { result, cwd } = runExample(t, recovery, { fail: 'import', existingJournal: true })
  assert.equal(result.status, 41)
  assert.equal(readFileSync(join(cwd, '.rer/local/recovery/later.rer'), 'utf8'), 'previous archive')
  assert.deepEqual(readdirSync(join(cwd, '.rer/local')).sort(), ['recovery'])
})

test('a failed journal copy leaves no staged archive and starts no import', t => {
  const { result, cwd, commands } = runExample(t, recovery, { stageFailure: true })
  assert.equal(result.status, 42)
  assert.deepEqual(commands, ['install'])
  assert.deepEqual(readdirSync(join(cwd, '.rer/local'), { recursive: true }).filter(name => name.endsWith('.rer')), [])
})
