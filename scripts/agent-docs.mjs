import { readFileSync, writeFileSync } from 'node:fs'
import { renderAgentDocumentation } from '../src/gasket/agent-door/documentation.ts'

const source = new URL('../agent-surface.json', import.meta.url)
const output = new URL('../docs/agents.md', import.meta.url)
const markdown = renderAgentDocumentation(JSON.parse(readFileSync(source, 'utf8')))

if (process.argv.includes('--check')) {
  if (readFileSync(output, 'utf8') !== markdown) throw new Error('Regenerate docs/agents.md with node scripts/agent-docs.mjs')
} else {
  writeFileSync(output, markdown)
}
