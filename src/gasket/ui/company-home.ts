import type { Bindings } from '../../auth.server'
import { admitted } from '../../base/setup-state'
import branding from '../../branding.json'
import { companyContent, companySiteReady } from '../first-run'
import { h } from './html'
import { page } from './shell'

export async function companyHome(request: Request, env: Bindings) {
  if (new URL(request.url).pathname !== '/' || !['GET', 'HEAD'].includes(request.method)
    || !admitted(request, env.AUTH_ORIGIN) || !await companySiteReady(env)) return null

  const { email, phone, website } = companyContent!
  const mailbox = typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : ''
  const phoneNumber = typeof phone === 'string' && /^\+?[\d(). -]+$/.test(phone)
    ? phone.replace(/[^+\d]/g, '') : ''
  const web = typeof website === 'string' ? URL.parse(website) : null
  const websiteHref = web && ['https:', 'http:'].includes(web.protocol) && !web.username && !web.password ? web.href : ''
  const response = await page(env, 'Equipment reporting', null, h`
    <div class="gk-first">
      <p class="gk-brand"><img src="/brand/mark.svg" alt="" width="40" height="40"><span data-rer-name>${branding.name}</span></p>
      <h1>Report equipment trouble</h1>
      <p class="gk-lede">Tell the site team which equipment is affected, where it is, and what happened. Include the label code if you see one.</p>
      ${mailbox ? h`<p>Email <a href="mailto:${encodeURIComponent(mailbox).replace('%40', '@')}">${mailbox}</a></p>` : ''}
      ${/\d/.test(phoneNumber) ? h`<p>Call <a href="tel:${phoneNumber}">${phone}</a></p>` : ''}
      ${!mailbox && !/\d/.test(phoneNumber) && websiteHref ? h`<p><a href="${websiteHref}">Find the site team on the company website</a></p>` : ''}
      <p><a class="gk-button gk-secondary" href="/signin?returnTo=%2Fapp">Staff sign in</a></p>
    </div>`)
  return request.method === 'HEAD' ? new Response(null, { headers: response.headers }) : response
}
