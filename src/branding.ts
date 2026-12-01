import defaults from './branding.json'
import { ink } from './base/theme-frame'

export const branding: {
  name: string
  primaryColor: string
  copy?: { workTitle?: string; assetsDescription?: string }
} = defaults

const accent = branding.primaryColor.toLowerCase()
const defaultAccent = '#1a40e2'
const themePath = '/gasket-theme.css'

// The static run site and installer use the seed theme. Installed pages use
// these overrides when the owner picks a different colour.
export const installedTheme = accent === defaultAccent ? '/rer-theme.css' : themePath

export function brandThemeResponse(request: Request): Response | null {
  if (installedTheme !== themePath || new URL(request.url).pathname !== themePath) return null
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  if (!/^#[0-9a-f]{6}$/.test(accent)) return null
  // Links and controls also appear on tinted surfaces. Shade light colours
  // so the same accent has readable text in both uses.
  const foreground = ink(accent) === '#ffffff' ? accent : `color-mix(in srgb, ${accent} 45%, black)`
  const css = `@import url('/rer-theme.css');
:root {
  --rer-accent: ${foreground};
  --rer-accent-text: #ffffff;
  --rer-link: ${foreground};
  --rer-focus: ${foreground};
  --blue: ${foreground};
  --blue-strong: color-mix(in srgb, ${foreground} 80%, black);
  --blue-tint: color-mix(in srgb, ${accent} 8%, white);
  --blue-line: color-mix(in srgb, ${accent} 22%, white);
}`
  return new Response(request.method === 'HEAD' ? null : css, {
    headers: { 'content-type': 'text/css; charset=utf-8', 'x-content-type-options': 'nosniff' },
  })
}
