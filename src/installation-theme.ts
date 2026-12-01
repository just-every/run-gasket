import branding from './branding.json'
import { ink } from './base/theme-frame'

export const installationThemePath = '/installation-theme.css'

export function installationThemeResponse(request: Request): Response | null {
  if (new URL(request.url).pathname !== installationThemePath) return null
  const headers = { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } })
  }

  const color = branding.primaryColor
  let css = '@import url("/rer-theme.css");\n'
  if (/^#[0-9a-f]{6}$/i.test(color) && color.toLowerCase() !== '#1a40e2') {
    css += `:root {
  --rer-accent: ${color};
  --rer-accent-text: ${ink(color)};
  --rer-link: color-mix(in srgb, ${color} 65%, #000);
  --rer-focus: var(--rer-link);
  --blue: var(--rer-accent);
  --blue-strong: var(--rer-link);
  --blue-tint: color-mix(in srgb, ${color} 10%, #fff);
  --blue-line: color-mix(in srgb, ${color} 25%, #fff);
}\n`
  }
  return new Response(request.method === 'HEAD' ? null : css, { headers })
}
