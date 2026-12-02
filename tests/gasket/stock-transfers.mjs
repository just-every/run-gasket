import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { harness } from './harness.mjs'
import { installation } from './installation.mjs'

export async function stockTransferJourney() {
  const clockInstant = Date.parse('2026-10-26T03:30:00Z')
  const h = await harness({ clockInstant, pmGate: true })
  try {
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Foundry', timezone: 'America/New_York' })
    async function signIn(role) {
      const email = `${role}@example.test`
      await h.api('access.give', owner, { email, name: role, role })
      return h.signIn(email)
    }
    const sender = await signIn('lead'), recipient = await signIn('supervisor')
    const part = (await h.api('part.create', sender, { number: 'SEAL-10', name: 'Pump seal', unit: 'each' })).id
    await h.api('part.receive', sender, { part, quantity: '11', unitPrice: '5.25', freight: '0.01' })
    const route = '/app/stores', fields = { part, sender: 'main', receiver: 'secondary', quantity: '10' }
    const page = async cookie => {
      const response = await h.raw(route, { cookie })
      assert.equal(response.status, 200)
      return response.text()
    }
    const submit = async (step, cookie, input) => {
      const saved = await h.submit(`transfer.${step}`, cookie, input, route)
      assert.equal(saved.searchParams.get('error'), null, saved.href)
    }
    const report = () => h.api('stores', recipient)
    const stock = () => h.api(`parts/${part}`, sender)
    const balances = async () => {
      const { mainOnHand, secondaryOnHand, onHand, valueCents } = await stock()
      return [mainOnHand, secondaryOnHand, onHand, valueCents]
    }

    await h.api('transfer.request', undefined, fields, 401)
    await h.api('transfer.request', recipient, fields, 403)
    await h.api('transfer.request', owner, fields, 403)
    await h.api('transfer.request', sender, { ...fields, receiver: 'main' }, 400)
    const otherSite = await h.raw('/api/gasket/transfer.request', { cookie: sender, body: fields, headers: { 'x-gasket-site': 'elsewhere' } })
    assert.equal(otherSite.status, 404)
    assert.match(await page(sender), /action="\/app\/do\/transfer.request"/)
    await submit('request', sender, fields)
    const transfer = (await report()).transfers.rows[0].id
    const current = async () => (await report()).transfers.rows.find(row => row.id === transfer)
    assert.equal((await current()).status, 'requested')
    await h.api('transfer.dispatch', sender, { transfer }, 409)
    await h.api('transfer.approve', sender, { transfer }, 403)
    assert.match(await page(recipient), /action="\/app\/do\/transfer.approve"/)
    await submit('approve', recipient, { transfer })
    assert.deepEqual(await balances(), ['11', '0', '11', 5776], 'Approval does not move stock')
    await h.api('transfer.dispatch', recipient, { transfer }, 403)
    const asset = (await h.api('asset.create', sender, { tag: 'PUMP-1', name: 'Seal test pump', location: 'Foundry' })).id
    const work = (await h.api('workorder.create', sender, { asset, title: 'Check pump seal', due: '2026-10-26' })).id
    const { reservations: [reservation] } = await h.api('workorder.reserve', sender, { workOrder: work, part, quantity: '2' })
    assert.equal((await h.api('transfer.dispatch', sender, { transfer }, 409)).error, 'transfer_stock_reserved')
    assert.deepEqual(await balances(), ['11', '0', '11', 5776])
    await h.api('reservation.release', sender, { reservation, reason: 'Work no longer needs this seal' })
    assert.match(await page(sender), /action="\/app\/do\/transfer.dispatch"/)
    await submit('dispatch', sender, { transfer })
    await h.api('transfer.dispatch', sender, { transfer }, 409)
    assert.deepEqual(await balances(), ['1', '0', '1', 525])
    const open = await current()
    assert.deepEqual([open.status, open.dispatched, open.inTransit, open.inTransitCents, open.ageDays], ['in_transit', '10', '10', 5251, 0])
    assert.equal((await h.setClockInstant(clockInstant + 90 * 60_000)).status, 204)
    assert.equal((await current()).ageDays, 1, 'Age follows the site’s calendar date')
    assert.equal((await h.api('stores?from=2000-01-01&to=2000-01-01', recipient)).transfers.rows[0].id, transfer)

    const receipt = { transfer, identity: 'delivery-1', quantity: '8' }
    await h.api('transfer.receive', sender, receipt, 403)
    await h.api('transfer.receive', recipient, { ...receipt, quantity: '11' }, 409)
    assert.doesNotMatch(await page(sender), /action="\/app\/do\/transfer.receive"/)
    const receiving = await page(recipient)
    assert.match(receiving, /Main storeroom → Secondary storeroom/)
    assert.match(receiving, /action="\/app\/do\/transfer.receive"/)
    assert.doesNotMatch(receiving, /action="\/app\/do\/transfer.loss"/)
    const results = await Promise.all([0, 1].map(() => h.api('transfer.receive', recipient, receipt)))
    assert.deepEqual(results.map(result => result.replayed).sort(), [false, true])
    assert.deepEqual(results.map(result => result.valueCents), [4201, 4201])
    const partial = await current()
    assert.deepEqual([partial.senderOnHand, partial.receiverOnHand, partial.received, partial.inTransit, partial.inTransitCents], ['1', '8', '8', '2', 1050])
    assert.deepEqual(await balances(), ['1', '8', '9', 4726])
    const listed = (await h.api('v1/parts', sender)).rows.find(row => row.id === part)
    assert.deepEqual([listed.mainOnHand, listed.secondaryOnHand, listed.onHand, listed.available], ['1', '8', '9', '1'])
    assert.equal((await h.api('part.count', sender, { part, counted: '1' }, 409)).error, 'count_storeroom_required')
    assert.equal((await h.api('part.count', sender, { part, counted: '1', storeroom: 'main' })).variance, '0')
    const lead = (await h.api('members', owner)).find(member => member.role === 'lead')
    const count = (await h.api('count.plan', sender, { title: 'Main shelf', part: [part], counter: lead.id })).id
    const line = (await h.api(`counts/${count}`, sender)).lines[0].id
    const counted = await h.api('count.submit', sender, { count, line: [line], counted: ['1'] })
    assert.equal(counted.lines[line], 'matched')
    const countDetail = (await h.api(`counts/${count}`, sender)).lines[0]
    assert.deepEqual([countDetail.expected, countDetail.onHand, countDetail.variance], ['1', '1', '0'])
    assert.deepEqual(await balances(), ['1', '8', '9', 4726], 'Counts use the Main shelf even with stock in transit and Secondary')

    const loss = { transfer, identity: 'loss-1', quantity: '2', reason: 'Two seals missing from the tote' }
    await h.api('transfer.loss', recipient, { ...loss, confirmed: true }, 403)
    await h.api('transfer.loss', owner, loss, 400)
    assert.match(await page(owner), /action="\/app\/do\/transfer.loss"/)
    await submit('loss', owner, { ...loss, confirmed: 'yes' })
    const closed = await current()
    assert.deepEqual([closed.status, closed.inTransit, closed.lost, closed.varianceCents], ['closed', '0', '2', 1050])
    assert.deepEqual(closed.events.map(({ kind, by }) => [kind, by]), [['approve', 'supervisor'], ['dispatch', 'lead'], ['receive', 'supervisor'], ['loss', 'Olive Owner']])
    assert.equal(closed.events.at(-1).reason, loss.reason)
    assert.equal((await report()).transfers.inTransitCents, 0)
    assert.match(await page(owner), /Two seals missing from the tote/)
    assert.equal((await h.api('transfer.receive', recipient, receipt)).replayed, true)
    assert.equal((await h.api('transfer.loss', owner, { ...loss, confirmed: true })).replayed, true)
    await h.api('transfer.receive', recipient, { ...receipt, quantity: '1' }, 409)
    await h.api('transfer.receive', recipient, { ...receipt, identity: 'late-delivery' }, 409)
    assert.deepEqual(await current(), closed)
    assert.deepEqual(await balances(), ['1', '8', '9', 4726])
    assert.deepEqual((await stock()).moves.filter(move => move.kind.startsWith('transfer_'))
      .map(({ kind, storeroom, quantity, value_cents }) => [kind, storeroom, quantity, value_cents]),
    [['transfer_in', 'secondary', '8', 4201], ['transfer_out', 'main', '-10', -5251]])
    const valuation = (await h.api('valuation', owner)).parts.find(row => row.id === part)
    assert.deepEqual([valuation.received, valuation.transferredOut, valuation.transferredIn, valuation.closing],
      [{ quantity: '11', valueCents: 5776 }, { quantity: '-10', valueCents: -5251 }, { quantity: '8', valueCents: 4201 }, { quantity: '9', valueCents: 4726 }])
    const csv = await (await h.raw('/app/stores/movements.csv', { cookie: recipient })).text()
    assert.match(csv, /Transfer dispatched,-10,-52.51,Transfer .*Main storeroom to Secondary storeroom/)
    assert.match(csv, /Transfer received,8,42.01,Transfer .*Main storeroom to Secondary storeroom/)

    const switchRole = async role => {
      await h.api('access.role', owner, { member: lead.id, role })
      return h.signIn('lead@example.test')
    }
    const back = (await h.api('transfer.request', sender, { ...fields, sender: 'secondary', receiver: 'main', quantity: '8' })).id
    const switchedApprover = await switchRole('supervisor')
    assert.equal((await h.api('transfer.approve', switchedApprover, { transfer: back }, 403)).error, 'transfer_independent_actor_required')
    await h.api('transfer.approve', owner, { transfer: back })
    const switchedSender = await switchRole('lead')
    await h.api('transfer.dispatch', switchedSender, { transfer: back })
    const switchedReceiver = await switchRole('supervisor')
    assert.equal((await h.api('transfer.receive', switchedReceiver, { transfer: back, identity: 'self-receipt', quantity: '8' }, 403)).error, 'transfer_independent_actor_required')
    assert.doesNotMatch(await page(switchedReceiver), /action="\/app\/do\/transfer.receive"/)
    await submit('receive', recipient, { transfer: back, identity: 'return-delivery', quantity: '8' })
    const leadAgain = await switchRole('lead')
    const returnedStock = await h.api(`parts/${part}`, leadAgain)
    assert.deepEqual([returnedStock.mainOnHand, returnedStock.secondaryOnHand, returnedStock.onHand, returnedStock.valueCents],
      ['9', '0', '9', 4726], 'A complete reverse transfer clears the other storeroom and keeps the value')

    const pending = (await h.api('transfer.request', leadAgain, { ...fields, quantity: '1' })).id
    await h.api('transfer.approve', owner, { transfer: pending })
    await h.api('transfer.dispatch', owner, { transfer: pending }, 403)
    await h.api('transfer.dispatch', leadAgain, { transfer: pending })
    const partialReceipt = { transfer: pending, identity: 'fractional-delivery', quantity: '0.4' }
    await h.api('transfer.receive', recipient, partialReceipt)
    const expectedReport = (await report()).transfers
    const expectedStock = await h.api(`parts/${part}`, recipient)
    const expectedAudit = (await h.api('audit?action=transfer.receive', owner)).rows
    assert.equal(expectedAudit.length, 3)

    const foreign = await harness({ vars: h.vars })
    try {
      const foreignOwner = await foreign.owner()
      assert.deepEqual((await foreign.api('stores', foreignOwner)).transfers.rows, [])
      await foreign.api('transfer.receive', foreignOwner, partialReceipt, 404)
    } finally {
      await foreign.close()
    }

    await h.stop()
    const archive = join(h.installation.root, 'exports', 'transfers.rer')
    await h.installation.rer('export', '--output', archive)
    const target = await installation()
    try {
      await target.rer('import', '--input', archive, '--yes')
      const restored = await harness({ installation: target, vars: h.vars, clockInstant: clockInstant + 90 * 60_000 })
      try {
        const restoredOwner = await restored.signIn(h.vars.OWNER_EMAIL)
        assert.equal((await restored.raw('/setup', { cookie: restoredOwner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
        const restoredRecipient = await restored.reinvite('supervisor@example.test', restoredOwner)
        assert.deepEqual((await restored.api('transfer.receive', restoredRecipient, partialReceipt)),
          { id: pending, quantity: '0.4', valueCents: 210, replayed: true })
        assert.deepEqual((await restored.api('stores', restoredRecipient)).transfers, expectedReport)
        assert.deepEqual(await restored.api(`parts/${part}`, restoredRecipient), expectedStock)
        assert.deepEqual((await restored.api('audit?action=transfer.receive', restoredOwner)).rows, expectedAudit)
      } finally {
        await restored.close()
      }

      const restoredArchive = join(target.root, 'exports', 'restored-transfers.rer')
      await target.rer('export', '--output', restoredArchive)
      const transferRows = async path => (await readFile(path, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
        .flatMap(record => record.items ?? []).filter(item => item.kind === 'row' &&
          (['gk_stock_transfers', 'gk_stock_transfer_events'].includes(item.table) ||
            (item.table === 'gk_part_moves' && item.row.transfer_kind)))
      const sourceRows = await transferRows(archive)
      assert.equal(sourceRows.length, 19, 'The archive carries requests, events and physical stock rows')
      assert.deepEqual(await transferRows(restoredArchive), sourceRows, 'Restore preserves every field in the transfer ledger')
    } finally {
      await target.remove()
    }
  } finally {
    await h.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await stockTransferJourney()
  console.log('PART-006 stock transfer journey passed')
}
