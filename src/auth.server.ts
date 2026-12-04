import { createOwnerMailProofHandler } from '@runeditrun/rer/modules/operator-auth'
import { attributedDatabase, withAccountAuthority } from './gasket/authority-audit'
import { createDependencies } from './modules/dependencies/index.mjs'
import { createIdpOwnerClaimHandler, createOwnerClaimHandler } from './modules/owner-claim/index.mjs'
import { firstRunResponse } from './base/setup'
import { fontHead } from './base/font-head'
import { fontDocumentResponse } from './base/font-response'
import { themeFrame } from './base/theme-frame'
import { createOperatorAuth, createAuthHandler, createSignInHandler, devGate, devNotFound, type AuthConfig } from './modules/operator-auth/index.mjs'
import { localDevelopment, operatorMail } from './mail.server.mjs'
import { branding } from './branding'
import { installationThemePath } from './installation-theme'

const theme = { href: installationThemePath, productName: branding.name, accentColor: branding.primaryColor }

export interface Bindings {
 DB: D1Database
 /** Built browser files; hosted deploys run the Worker first (staticAssetResponse). */
 ASSETS?: Fetcher
 RER_DEPLOY_SOURCE?: string
 RER_DEPLOY_FINGERPRINT?: string
 RER_DEPLOY_VERSION?: string
 RER_VERSION?: { id: string }
 IDENTITY_PROVIDER?: string
 AUTH_ORIGIN: string
 AUTH_LOCAL?: string
 RER_DEV_ORIGIN?: string
 /** Local runtimes only: the checkout's key gate and dev identity switch. Deploy refuses both. */
 RER_MODELS_SERVICE?: string
 RER_MODELS_KEY?: string
 RER_DEV_KEY?: string
 RER_DEV_IDENTITY?: string
 RER_INSTALLATION_ID?: string
 RER_MANAGEMENT_ORIGIN?: string
 RER_BUSINESS_TRUST?: string
 RER_DEMO?: string
 RER_OWNER_CLAIM_PUBLIC_KEYS?: string
 RER_OWNER_CLAIM_ISSUER?: string
 RER_OWNER_CLAIM_INSTALLATION_ID?: string
 OWNER_EMAIL: string
 INSTALLATION_KEY?: string
 INSTALLATION_KEY_PREVIOUS?: string
 SESSION_SECRET: string
 SETUP_TOKEN?: string
 MAIL_PROVIDER?: 'none' | 'development' | 'rer' | 'resend' | 'sendgrid' | 'cloudflare'
 MAIL_FROM?: string
 MAIL_API_KEY?: string
 MAIL_RELAY_URL?: string
 MAIL_ACCOUNT_ID?: string
 GASKET_INBOUND_ADDRESS?: string
 GASKET_INBOUND_PORTAL?: string
 GASKET_INBOUND_SECRET?: string
}

export const runtimeBindings = (env: Bindings): Bindings => env.RER_DEV_ORIGIN && env.AUTH_LOCAL === 'true' ? { ...env, AUTH_ORIGIN: env.RER_DEV_ORIGIN } : env
export const authConfig = (env: Bindings): AuthConfig => ({ dependencies: true, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true', OWNER_EMAIL: env.OWNER_EMAIL, SESSION_SECRET: env.SESSION_SECRET, INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS, SETUP_TOKEN: env.SETUP_TOKEN, MAIL_FROM: env.MAIL_PROVIDER === 'none' ? undefined : env.MAIL_FROM, branding: { productName: branding.name, accentColor: branding.primaryColor, signInPath: '/signin', theme: theme.href } })
const ownerMail = createOwnerMailProofHandler((env: Bindings) => ({
 db: env.DB, config: authConfig(env), mailSender: operatorMail(env), mailProofDeployment: env,
}))

export function operatorAuth(env: Bindings) {
 const auth = createOperatorAuth({ db: attributedDatabase(env.DB), config: authConfig(env), mailSender: operatorMail(env), clientIp: request => request.headers.get('CF-Connecting-IP') ?? '' })
 const attributed = async <T,>(request: Request, action: string, run: () => Promise<T>) => {
  const session = await auth.getSession(request)
  if (!session) return run()
  return withAccountAuthority(env.DB, session.operator.id, action, run)
 }
 return { ...auth,
  emailSignInAvailable: env.MAIL_PROVIDER !== 'none' && auth.emailSignInAvailable,
  setRole: (request: Request, operator: string, role: 'owner' | 'member') => attributed(request, 'operator.role', () => auth.setRole(request, operator, role)),
  setOperatorStatus: (request: Request, operator: string, status: 'active' | 'inactive') => attributed(request, 'operator.status', () => auth.setOperatorStatus(request, operator, status)),
 }
}

const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow' }

/** rer keeps operator@rer.invalid for its own operator account: a self email change never takes a @rer.invalid address.
 *  Reads the body as Base's readInput does (JSON or a urlencoded form; Base refuses duplicate fields), so it sees the email the route would. */
async function reservedEmailChange(request: Request) {
 if (new URL(request.url).pathname !== '/auth/email' || request.method !== 'POST') return false
 const type = request.headers.get('content-type')?.split(';')[0], text = await boundedText(request.clone())
 if (text === null) return false
 let email: unknown
 try { email = type === 'application/json' ? (JSON.parse(text) as { email?: unknown })?.email : type === 'application/x-www-form-urlencoded' ? new URLSearchParams(text).get('email') : undefined } catch { return false }
 return typeof email === 'string' && email.trim().toLowerCase().endsWith('@rer.invalid')
}
export async function authResponse(request: Request, original: Bindings): Promise<Response | null> {
 const env = runtimeBindings(original), url = new URL(request.url)
 const proof = await ownerMail(request, env)
 if (proof) return proof
 if (url.pathname.startsWith('/.well-known/rer-') || url.pathname.startsWith('/auth/dependencies/')) {
  const linked = await createDependencies({ db: env.DB, INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS, origin: env.AUTH_ORIGIN, name: branding.name, provider: env.IDENTITY_PROVIDER, local: env.AUTH_LOCAL === 'true', auth: operatorAuth(env), claimOwner: token => createIdpOwnerClaimHandler({db:env.DB,authConfig:authConfig(env),clientIp:()=>request.headers.get('CF-Connecting-IP')??''})(new Request(env.AUTH_ORIGIN+'/auth/owner-claim',{method:'POST',headers:{Host:new URL(env.AUTH_ORIGIN).host,Origin:env.AUTH_ORIGIN,'Content-Type':'application/json'},body:JSON.stringify({token})})) }).handle(request)
  if (linked) return linked
 }
 if (url.pathname === '/auth/owner-claim' && env.RER_OWNER_CLAIM_PUBLIC_KEYS) return createOwnerClaimHandler({ db: env.DB, authConfig: authConfig(env), clientIp: req => req.headers.get('CF-Connecting-IP') ?? '', issuer: env.RER_OWNER_CLAIM_ISSUER ?? '', installationId: env.RER_OWNER_CLAIM_INSTALLATION_ID ?? '', appOrigin: env.AUTH_ORIGIN, expectedEmail: env.OWNER_EMAIL, publicKeys: JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS) })(request)
 if (url.pathname === '/auth/owner-claim') return createIdpOwnerClaimHandler({db:env.DB,authConfig:authConfig(env),clientIp:req=>req.headers.get('CF-Connecting-IP')??''})(request)
 // The key exchange answers only a local runtime holding RER_DEV_KEY.
 if (url.pathname === '/__dev/key') {
  const gate = localDevelopment(env) ? devGate({ key: env.RER_DEV_KEY, origin: env.AUTH_ORIGIN, local: true }) : null
  return gate ? await gate.exchange(request) ?? devNotFound() : devNotFound()
 }
 // The shared server-rendered sign-in page: plain forms that work before any script.
 if (url.pathname === '/signin') {
  const page = await createSignInHandler(operatorAuth(env), { defaultReturnTo: '/setup' })(request)
  if (page) return fontDocumentResponse(page)
 }
 if (await reservedEmailChange(request)) return Response.json({ error: 'email_reserved' }, { status: 403, headers: privateHeaders })
 if (url.pathname.startsWith('/auth/')) {
  const response = await createAuthHandler(operatorAuth(env))(request)
  if (env.MAIL_PROVIDER === 'none' && response?.status === 503 && response.headers.get('content-type')?.startsWith('application/json')) {
   const body: { error?: string } = await response.json()
   return Response.json(body.error === 'mail_unavailable' ? { error: 'mail_off' } : body, response)
  }
  if (url.pathname === '/auth/signout' && request.method === 'POST' && response?.status === 204) {
   const headers = new Headers(response.headers)
   // Storage clearing also applies to fetch callers. The durable generation
   // fences stale open forms and browsers which do not implement this header.
   headers.set('Clear-Site-Data', '"storage"')
   const cookie = `gasket-draft-signout_${url.port || (url.protocol === 'https:' ? '443' : '80')}`
   headers.append('Set-Cookie', `${cookie}=${crypto.randomUUID()}; Path=/; Max-Age=34560000; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}`)
   if (request.headers.get('sec-fetch-mode') === 'navigate' && request.headers.get('accept')?.includes('text/html')) {
    headers.set('content-type', 'text/html; charset=utf-8')
    headers.set('content-security-policy', "default-src 'none'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Signed out</title><script src="/request-drafts-clear.js" defer></script></head><body><p role="status">Clearing drafts from this device…</p></body></html>', { status: 200, headers })
   }
   return new Response(null, { status: 204, headers })
  }
  return fontDocumentResponse(response)
 }
 if (url.pathname === '/setup' || url.pathname === '/app' || url.pathname.startsWith('/app/')) {
  const setup = await firstRunResponse(request, env, operatorAuth(env), { theme })
  if (setup) return setup
 }
 return null
}
/** The body as UTF-8, read no further than Base's 8 KiB input limit (null past it or unreadable: Base refuses those too). */
async function boundedText(request: { body: ReadableStream<Uint8Array> | null }) {
 const reader = request.body?.getReader(), chunks: Uint8Array[] = []
 let length = 0
 if (!reader) return ''
 try {
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
   length += next.value.byteLength
   if (length > 8192) { await reader.cancel(); return null }
   chunks.push(next.value)
  }
  const bytes = new Uint8Array(length); let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
 } catch { return null }
}
