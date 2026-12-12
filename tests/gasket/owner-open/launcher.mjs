import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

// The ready event carries a local credential. Keep it inside the test.
export function localRer(cwd) {
  const launcher = realpathSync(resolve(cwd, 'node_modules/@runeditrun/rer/global/rer.mjs'))
  return function rer(...args) {
    const child = spawn(process.execPath, [launcher, ...args, '--json'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
    const ready = Promise.withResolvers()
    createInterface({ input: child.stdout }).on('line', line => {
      let event
      try { event = JSON.parse(line) } catch { return }
      if (event.event === 'ready') ready.resolve(event)
    })
    const done = new Promise(resolve => child.once('close', code => {
      ready.resolve(null)
      resolve(code)
    }))
    return { ready: ready.promise, done }
  }
}
