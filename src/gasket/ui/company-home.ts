import type { Bindings } from '../../auth.server'
import { admitted } from '../../base/setup-state'
import branding from '../../branding.json'
import { companyContent, companySiteReady } from '../first-run'
import { h } from './html'
import { page } from './shell'

export async function companyHome(request: Request, env: Bindings) {
  if (!companyContent || new URL(request.url).pathname !== '/' || !['GET', 'HEAD'].includes(request.method)
    || !admitted(request, env.AUTH_ORIGIN) || !await companySiteReady(env)) return null

  const { email, phone, website } = companyContent
  const mailbox = typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : ''
  const dial = typeof phone === 'string' ? /^(\+?[\d(). -]+?)(?:\s*(?:ext\.?|x|#)\s*(\d+))?$/i.exec(phone) : null
  const phoneNumber = dial?.[1].replace(/[^+\d]/g, '') ?? ''
  const telephone = /\d/.test(phoneNumber) ? phoneNumber + (dial?.[2] ? `;ext=${dial[2]}` : '') : ''
  const web = typeof website === 'string' ? URL.parse(website) : null
  const websiteHref = web && ['https:', 'http:'].includes(web.protocol) && !web.username && !web.password ? web.href : ''
  const canReport = Boolean(mailbox || telephone || websiteHref)
  const response = await page(env, canReport ? 'Equipment reporting' : 'Maintenance workspace', null, h`
    <div class="gk-first">
      <p class="gk-brand"><img src="/brand/mark.svg" alt="" width="40" height="40"><span data-rer-name>${branding.name}</span></p>
      <h1>${canReport ? 'Report equipment trouble' : 'Maintenance workspace'}</h1>
      ${canReport ? h`<p class="gk-lede">Tell the site team which equipment is affected, where it is, and what happened. Include the label code if you see one.</p>` : ''}
      ${mailbox ? h`<p>Email <a href="mailto:${encodeURIComponent(mailbox).replace('%40', '@')}">${mailbox}</a></p>` : ''}
      ${telephone ? h`<p>Call <a href="tel:${telephone}">${phone}</a></p>` : ''}
      ${!mailbox && !telephone && websiteHref ? h`<p><a href="${websiteHref}">Find the site team on the company website</a></p>` : ''}
      <p><a class="gk-button gk-secondary" href="/signin?returnTo=%2Fapp">Staff sign in</a></p>
    </div>`)
  return request.method === 'HEAD' ? new Response(null, { headers: response.headers }) : response
}
