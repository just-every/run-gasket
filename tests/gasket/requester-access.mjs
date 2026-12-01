import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { browserContext, requestFixture } from './requests.mjs'
import { file } from './harness.mjs'
import { png } from './fixtures.mjs'

export async function requesterAccessJourney() {
  const { h, cookie, asset, portal, target, payload, post } = await requestFixture()
  let browser, context
  try {
    const email = 'customer@external.example.test', invite = { name: 'Ari Customer', email, portal }
    const portalPath = `/request/${portal}`
    const otherPortal = (await h.api('request.portal', cookie.owner, { name: 'Staff-only fault report' })).id
    const publicPortal = (await h.api('request.portal', cookie.owner, { name: 'Public faults', mode: 'public', publicConsent: true })).id
    const otherTarget = (await h.api('request.target', cookie.owner, { portal: otherPortal, kind: 'location', name: 'Staff floor', publishConsent: true })).id
    assert.equal((await h.raw(portalPath)).status, 303)
    await h.api('access.requesterInvite', cookie.lead, invite, 403)
    await h.api('access.requesterInvite', cookie.owner, { ...invite, portal: publicPortal }, 409)
    await h.api('access.requesterInvite', cookie.owner, { ...invite, email: 'tech@example.test' }, 409)
    const ownerPage = await h.raw('/app/access', { cookie: cookie.owner })
    assert.match(await ownerPage.text(), /Request-only access/)
    const invited = await h.submit('access.requesterInvite', cookie.owner, invite, '/app/access')
    assert.equal(invited.searchParams.get('notice'), 'Saved.')
    await h.api('access.give', cookie.owner, { name: invite.name, email, role: 'maintainer' }, 409)

    const newestLink = (address = email) => {
      const mail = h.mails.findLast(message => message.to.includes(address))
      const link = mail?.text.match(/https:\/\/\S+/)?.[0]
      assert.ok(link, 'native sign-in email reached the invited address')
      const url = new URL(link)
      assert.equal(url.pathname, '/auth/confirm')
      assert.ok(url.searchParams.has('token'), 'native confirmation link was issued')
      return url
    }
    const confirm = async (url, status = 303) => {
      const confirmed = await h.raw('/auth/confirm', { body: { token: url.searchParams.get('token') } })
      assert.equal(confirmed.status, status)
      if (status !== 303) return
      assert.equal(confirmed.headers.get('location'), portalPath)
      return confirmed.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    }
    const confirmNewestMail = async () => {
      const url = newestLink()
      assert.equal((await h.raw(url.pathname + url.search)).status, 200)
      return confirm(url)
    }
    const requester = await confirmNewestMail()
    assert.equal((await h.raw('/app', { cookie: requester })).headers.get('location'), '/app/requests')
    assert.deepEqual(await h.api('v1/requests', requester), [])

    const staffReceipt = await post()
    const [staff] = await h.api('requests', cookie.lead)
    const staffDetail = await h.api(`requests/${staff.id}`, cookie.lead)
    const secretWork = { asset, title: 'Private internal repair', due: '2026-12-02' }
    const { id: work } = await h.api('workorder.create', cookie.lead, secretWork)
    await h.api('comment.post', cookie.lead, { workOrder: work, body: 'Private internal costing', photo: [file('internal.png', png, 'image/png')] })
    const [comment] = (await h.api(`work/${work}/comments`, cookie.lead)).comments

    const opened = await browserContext(h, requester)
    browser = opened.browser
    context = opened.context
    const page = opened.page
    assert.equal((await page.goto(h.origin + portalPath)).status(), 200)
    assert.equal(await page.getByRole('heading', { name: 'Assembly fault report' }).count(), 1)
    assert.equal(await page.getByText('Private financial pump name').count(), 0)
    await page.locator('[name=target]').selectOption(target)
    await page.locator('[name=description]').fill('External requester heard a bearing rattle')
    await page.locator('[name=contact]').fill(email)
    await page.locator('[name=field_stopped]').selectOption('No')
    await page.locator('[name=photo]').setInputFiles({ name: 'bearing.png', mimeType: 'image/png', buffer: png })
    await Promise.all([page.waitForURL('**/received/*'), page.getByRole('button', { name: 'Send request' }).click()])
    assert.equal(await page.getByRole('heading', { name: 'Request received' }).count(), 1)
    const receipt = new URL(page.url()).pathname
    assert.equal((await h.raw(receipt)).status, 404)
    assert.equal((await h.raw(receipt, { cookie: cookie.other })).status, 404)

    await page.getByRole('link', { name: 'Your requests' }).click()
    const [own] = await h.api('requests', requester)
    assert.equal(own.description, 'External requester heard a bearing rattle')
    assert.equal(own.status, 'new')
    assert.equal(await page.getByText(payload.description).count(), 0)
    await page.getByRole('link', { name: `R-${own.number}` }).click()
    assert.equal(await page.getByText(own.description).count(), 1)
    const initial = await h.api(`requests/${own.id}`, cookie.lead)
    await h.api('request.triage', cookie.lead, { request: own.id, version: initial.version, decision: 'approve', impact: 'running', reason: 'Internal approval note' })
    const approved = await h.api(`requests/${own.id}`, cookie.lead)
    const converted = await h.api('request.convert', cookie.lead, { request: own.id, version: approved.version, due: '2026-12-02' })
    const detail = await h.api(`v1/requests/${own.id}`, requester)
    assert.equal(detail.status, 'converted')
    assert.deepEqual(detail.answers, { stopped: 'No' })
    for (const key of ['work_order_id', 'asset_id', 'duplicate_of', 'timeline', 'clock', 'assignee_id']) assert.ok(!Object.hasOwn(detail, key), key)
    const photo = await h.raw(`/app/request-files/${detail.files[0].id}`, { cookie: requester })
    assert.equal(photo.status, 200)
    assert.deepEqual(Buffer.from(await photo.arrayBuffer()), png)

    for (const path of [`/app/requests/${staff.id}`, `/app/request-files/${staffDetail.files[0].id}`, staffReceipt.receipt]) {
      assert.equal((await h.raw(path, { cookie: requester })).status, 404)
    }
    await h.api(`requests/${staff.id}`, requester, undefined, 404)
    await h.api(`v1/requests/${staff.id}`, requester, undefined, 404)
    for (const path of [`/app/work/${work}`, `/app/work/${converted.id}`, `/app/assets/${asset}`, `/app/comment-photos/${comment.photos[0].id}`, '/app/work.csv', '/app/access']) {
      const denied = await h.raw(path, { cookie: requester })
      assert.equal(denied.status, 403, path)
      assert.ok(!(await denied.text()).includes('Private internal'), path)
    }
    for (const path of [`work/${work}`, `v1/work/${converted.id}`, `work/${work}/comments`, `assets/${asset}/comments`, 'sites', 'request-report']) {
      await h.api(path, requester, undefined, 403)
    }
    for (const path of ['workorder.create', 'v1/workorder.create']) await h.api(path, requester, secretWork, 403)
    assert.equal((await h.raw('/app/do/workorder.create', { cookie: requester, form: new FormData() })).status, 403)
    assert.equal((await h.raw(`/request/${otherPortal}`, { cookie: requester })).status, 403)
    await post({ ...payload, target: otherTarget, submissionKey: randomUUID() }, requester, 403, otherPortal)
    assert.equal((await h.raw('/api/gasket/requests', { cookie: requester, headers: { 'x-gasket-site': 'other' } })).status, 403)

    const secondary = 'another@external.example.test'
    const second = await h.api('access.requesterInvite', cookie.owner, { ...invite, email: secondary })
    const cancelledLink = newestLink(secondary)
    await h.api('access.requesterRevoke', cookie.owner, { requester: second.id })
    await h.api('access.requesterInvite', cookie.owner, { ...invite, email: secondary })
    await confirm(cancelledLink, 400)
    const another = await confirm(newestLink(secondary))
    assert.deepEqual(await h.api('requests', another), [])
    await h.api(`requests/${own.id}`, another, undefined, 404)
    assert.equal((await h.raw(`/app/request-files/${detail.files[0].id}`, { cookie: another })).status, 404)
    assert.equal((await h.raw(receipt, { cookie: another })).status, 404)

    assert.equal((await h.raw('/auth/magic-link', { body: { email, returnTo: portalPath } })).status, 202)
    const staleLink = newestLink()
    const event = (await h.api('audit?action=access.requesterinvite', cookie.owner)).rows.find(row => row.subject !== second.id)
    await h.api('access.requesterRevoke', cookie.lead, { requester: event.subject }, 403)
    const revoked = await h.submit('access.requesterRevoke', cookie.owner, { requester: event.subject }, '/app/access')
    assert.equal(revoked.searchParams.get('notice'), 'Saved.')
    for (const path of [portalPath, '/app/requests', `/app/requests/${own.id}`, `/app/request-files/${detail.files[0].id}`]) {
      assert.equal((await h.raw(path, { cookie: requester })).status, 303)
    }
    assert.equal((await h.raw(receipt, { cookie: requester })).status, 404)
    await h.api(`v1/requests/${own.id}`, requester, undefined, 401)
    assert.equal((await h.raw('/auth/session', { cookie: requester })).status, 401)
    await post({ ...payload, submissionKey: randomUUID() }, requester, 401)
    const mailCount = h.mails.length
    assert.equal((await h.raw('/auth/magic-link', { body: { email } })).status, 202)
    assert.equal(h.mails.length, mailCount)
    h.setMailOutcome('rejected')
    await h.api('access.requesterInvite', cookie.owner, invite, 503)
    const rejectedLink = newestLink()
    h.setMailOutcome('accepted')
    const afterFailedInvite = h.mails.length
    assert.equal((await h.raw('/auth/magic-link', { body: { email } })).status, 202)
    assert.equal(h.mails.length, afterFailedInvite, 'a failed reinvitation leaves the account inactive')
    await confirm(rejectedLink, 400)
    await h.api('access.requesterInvite', cookie.owner, invite)
    await h.api('requests', requester, undefined, 401)
    await confirm(staleLink, 400)
    assert.equal((await h.api('requests', await confirmNewestMail()))[0].id, own.id)
    console.log('ADMIN-004 email invitation, private fault portal, own-request status and photos, internal record refusal and immediate revocation passed')
  } finally {
    await context?.close()
    await browser?.close()
    await h.close()
  }
}
