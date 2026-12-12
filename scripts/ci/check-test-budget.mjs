import { readdirSync, readFileSync } from 'node:fs'

// Use --count to measure the value recorded in test-budget.json.
// Update the standalone entries below when adding a separate Verify scenario.
const root = new URL('../../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')
const count = (path, pattern) => [...read(path).matchAll(pattern)].length

const requests = read('tests/gasket/requests.mjs').match(/\bconst journeys\s*=\s*\{([^{}]*)\}/)
if (!requests) throw new Error('Could not find the request journey registry')
const requestCases = requests[1].split(',').map(entry => entry.trim()).filter(Boolean)
if (requestCases.some(entry => !/^(?:\w+\s*:\s*)?\w+$/.test(entry))) {
  throw new Error('The request journey registry must contain named journey functions')
}

const siteTests = readdirSync(new URL('tests/site/', root))
  .filter(name => name.endsWith('.test.mjs'))
  .reduce((total, name) => total + count(`tests/site/${name}`, /^\s*(?:test|it)(?:\.(?:skip|todo|only))?\s*\(/gm), 0)
const agentSurface = JSON.parse(read('agent-surface.json'))
const nativeJourney = read(agentSurface.verification.journey)
const nativeCaseNames = new Set(
  [...nativeJourney.matchAll(/^import\s+(?:\{\s*(\w+)\s*\}|(\w+))\s+from\s+['"]\.\//gm)]
    .map(([, named, defaultImport]) => named ?? defaultImport),
)
const nativeCases = [...nativeJourney.matchAll(/^  await\s+(\w+)\(/gm)]
  .filter(([, name]) => nativeCaseNames.has(name)).length

// Each independently run scenario counts once. Flow shards partition the same
// registrations. Browser steps, dataset rows and assertions stay in their case.
const suites = {
  flows: count('tests/gasket/flows.mjs', /^\s*await\s+check\s*\(/gm),
  requests: requestCases.length,
  site: siteTests,
  runtime: 1,
  'first-content': count('tests/first-content.mjs', /^  \['/gm),
  // Sign-in delivery, email changes, mail off, and managed owner mailbox proof.
  'email-link': 4,
  // The populated migration proof and the stock proposal journey.
  'agent-stock': 2,
  'archive-recovery': 1,
  'owner-open': 1,
  // RER runs the declared scenario, the native Core proof, and its delegates.
  'agent-surface': Number(agentSurface.journey.length > 0),
  'agent-native': 1 + nativeCases,
}
const counted = Object.values(suites).reduce((total, cases) => total + cases, 0)
console.log(`Gasket tests: ${counted} (${Object.entries(suites).map(([suite, cases]) => `${suite} ${cases}`).join(', ')})`)

if (process.argv.includes('--count')) process.exit(0)

const budget = JSON.parse(read('test-budget.json'))
if (!Number.isInteger(budget.cap) || budget.cap < 1 || budget.cap > 200) {
  throw new Error('test-budget.json must use a positive integer cap of 200 or fewer')
}
if (counted > budget.cap) throw new Error(`Gasket has ${counted} tests, above its cap of ${budget.cap}`)
if (counted !== budget.counted) {
  throw new Error(`Update test-budget.json to record the measured count of ${counted}`)
}
