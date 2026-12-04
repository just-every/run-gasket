import type { Bindings } from '../../auth.server'
import { capabilities, gasketTools, notTools, specialist } from './index'
import { renderAgentDocumentation } from './documentation'

/** Public documentation contains declarations only. */
export function agentDocumentation(request: Request, env: Bindings): Response | null {
  if (new URL(request.url).pathname !== '/docs/agents') return null
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  return new Response(request.method === 'HEAD' ? null : renderAgentDocumentation({ specialist, tools: gasketTools(env), capabilities, notTools }), {
    headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  })
}
