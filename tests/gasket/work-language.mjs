// ADMIN-013: one assigned checklist, seen by two signed-in people on the same site.
import assert from 'node:assert/strict'
import { browserContext } from './requests.mjs'

export async function technicianWorkLanguage(h, cookie) {
  const tech = await h.api('me', cookie.tech)
  const title = 'Gauge check <line B>'
  const inspection = 'Inspect seal & housing'
  const instruction = 'Read the gauge marked "outlet"'
  const note = 'Sello íntegro  ·  original <A&B> '
  const reading = '12.50'
  const checklist = await h.api('checklist.create', cookie.lead, {
    name: 'Gauge & seal', items: [inspection, instruction + ' | number psi 0..30', 'Gauge position | options Top, Bottom'],
  })
  const template = await h.api('template.save', cookie.lead, { name: 'Gauge round', title, instructions: 'Follow drawing <B>', checklist: checklist.id })
  const work = await h.api('workorder.create', cookie.lead, { location: 'Station A', template: template.id, due: tech.today, assignee: tech.id })
  const other = await h.api('me', cookie.other)
  await h.api('workorder.create', cookie.lead, { title: 'Unrelated assignment', location: 'Station B', due: tech.today, assignee: other.id })
  const path = '/app/work/' + work.id
  await h.api('language.catalog', cookie.owner, { key: 'saveResults', value: '' })
  const fallback = await (await h.raw(path, { cookie: cookie.tech })).text()
  assert.match(fallback, />Save results \[Sin traducir: inglés\]<\/button>/)
  const catalog = await (await h.raw('/app/settings/language/catalog.json', { cookie: cookie.owner })).json()
  assert.deepEqual(catalog.languages.find(row => row.locale === 'es-US').missing, ['saveResults'])
  await h.api('language.catalog', cookie.owner, { key: 'saveResults', reset: true })

  const technician = await browserContext(h, cookie.tech)
  const { page } = technician
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(h.origin + '/app')
    assert.equal(await page.locator('html').getAttribute('lang'), 'es-US')
    await page.getByRole('link', { name: 'Asignadas a mí', exact: true }).click()
    await page.getByRole('heading', { name: 'Trabajo', exact: true }).waitFor()
    assert.equal(await page.getByText('Unrelated assignment', { exact: true }).count(), 0)
    const row = page.getByRole('row').filter({ hasText: title })
    await row.getByText('Vence hoy', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await row.getByRole('link', { name: title, exact: true }).click()
    const card = page.locator('#checklist')
    await card.getByRole('heading', { name: 'Gauge & seal, revisión 1' }).waitFor()
    await page.getByText('Follow drawing <B>', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await card.getByRole('group', { name: inspection }).getByLabel('Aprobado', { exact: true }).check()
    const gauge = card.getByRole('group', { name: instruction })
    await gauge.getByLabel('Lectura (psi)').fill('sin lectura')
    await gauge.getByLabel('Nota').fill(note)
    await card.getByLabel('Respuesta').selectOption({ label: 'Top' })
    const submit = page.getByRole('button', { name: 'Enviar a revisión', exact: true })
    assert.ok(await submit.isDisabled())
    const save = card.getByRole('button', { name: 'Guardar resultados', exact: true })
    await save.click()
    const alert = card.getByRole('alert')
    await alert.getByText(/Revise la lectura o la respuesta de cada paso/).waitFor()
    assert.match(await alert.innerText(), /No se guardó nada en este envío/)
    assert.match(await alert.innerText(), /Sus datos siguen en este formulario/)
    assert.equal(await gauge.getByLabel('Lectura (psi)').inputValue(), 'sin lectura')
    assert.equal(await gauge.getByLabel('Nota').inputValue(), note)
    assert.ok(await card.getByLabel('Aprobado', { exact: true }).isChecked())
    assert.equal(await card.getByLabel('Respuesta').inputValue(), 'Top')
    const receipt = await alert.getByRole('link', { name: 'Consultar el comprobante de guardado en otra pestaña.' }).getAttribute('href')
    const receiptPage = await technician.context.newPage()
    await receiptPage.goto(h.origin + receipt)
    await receiptPage.getByRole('heading', { name: 'Comprobante de guardado' }).waitFor()
    assert.equal(await receiptPage.getByRole('status').innerText(), 'No se guardó nada en este envío.')
    await receiptPage.close()
    assert.ok((await h.api('work/' + work.id, cookie.lead)).items.every(item => item.result === null))

    await gauge.getByLabel('Lectura (psi)').fill(reading)
    // The corrected save commits, but the reply is lost. Follow the receipt without replaying it.
    await page.route('**/app/do/workorder.results', async route => {
      assert.equal((await route.fetch()).status(), 200)
      await route.abort('failed')
    }, { times: 1 })
    await save.click()
    await alert.getByText(/Se perdió la conexión.*El servidor confirmó el envío/).waitFor()
    assert.ok(await save.isDisabled())
    assert.equal(await gauge.getByLabel('Nota').inputValue(), note)
    const confirmedReceipt = await alert.getByRole('link').getAttribute('href')
    await page.goto(h.origin + confirmedReceipt)
    await page.getByRole('link', { name: 'Revisar los registros guardados' }).click()
    await page.getByText('Esta orden está lista para revisión.', { exact: true }).waitFor()
    assert.equal(await gauge.getByLabel('Lectura (psi)').inputValue(), reading)
    assert.equal(await gauge.getByLabel('Nota').inputValue(), note)
    await submit.click()
    await card.getByRole('table', { name: 'Resultados de la lista' }).waitFor()
    await page.getByText('Pendiente de revisión', { exact: true }).waitFor()
    const lead = await browserContext(h, cookie.lead)
    try {
      await lead.page.goto(h.origin + '/app?state=open')
      await lead.page.getByRole('link', { name: 'Assigned to me', exact: true }).waitFor()
      await lead.page.goto(h.origin + path)
      assert.equal(await lead.page.locator('html').getAttribute('lang'), 'en-US')
      await lead.page.getByRole('link', { name: 'Work orders', exact: true }).waitFor()
      const results = lead.page.getByRole('table', { name: 'Checklist results' })
      await results.getByRole('columnheader', { name: 'Reading or answer' }).waitFor()
      const saved = results.getByRole('row').filter({ hasText: instruction })
      for (const value of ['Pass', reading + ' psi', note.trim().replace(/ +/g, ' '), tech.name]) {
        await saved.getByRole('cell', { name: value, exact: true }).waitFor()
      }
      await results.getByRole('row').filter({ hasText: 'Gauge position' }).getByRole('cell', { name: 'Top', exact: true }).waitFor()
      const detail = await h.api('work/' + work.id, cookie.lead)
      assert.equal(detail.status, 'submitted')
      assert.deepEqual([detail.items[1].text, detail.items[1].result.value, detail.items[1].unit, detail.items[1].result.note, detail.items[1].result.recorded_by], [instruction, reading, 'psi', note, tech.name])
      assert.equal(detail.items[0].result.outcome, 'pass')
    } finally {
      await lead.context.close()
      await lead.browser.close()
    }
  } finally {
    await technician.context.close()
    await technician.browser.close()
  }
}
