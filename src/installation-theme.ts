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
    const text = ink(color)
    // Keep link and focus colors readable on pale surfaces, even with a very light accent.
    const maxLinkChannel = 105
    const brightestChannel = Math.max(...[1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16)))
    const link = brightestChannel <= maxLinkChannel ? color : `color-mix(in srgb, ${color} ${Math.floor(100 * maxLinkChannel / brightestChannel)}%, #000)`
    css += `:root {
  --rer-accent: ${color};
  --rer-accent-text: ${text};
  --rer-link: ${link};
  --rer-focus: var(--rer-link);
  --gk-accent-hover: color-mix(in srgb, ${color} 88%, ${text === '#ffffff' ? '#000' : '#fff'});
  --blue: var(--rer-accent);
  --blue-strong: var(--rer-link);
  --blue-tint: color-mix(in srgb, ${color} 10%, #fff);
  --blue-line: color-mix(in srgb, ${color} 25%, #fff);
}\n`
  }
  return new Response(request.method === 'HEAD' ? null : css, { headers })
}
