import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { DataType, DataValue, MessageSecurityMode, OPCUACertificateManager, OPCUAServer, SecurityPolicy, StatusCodes } from 'node-opcua'
import { harness } from './harness.mjs'
import { installation } from './installation.mjs'

const command = fileURLToPath(new URL('../../scripts/opcua-gateway.mjs', import.meta.url))
const exec = promisify(execFile)
const noWrites = 'CurrentRead'
const nodeId = 'ns=1;s=Temperature'

async function eventually(probe, message) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const found = await probe()
    if (found) return found
    await delay(150)
  }
  assert.fail(message)
}

export async function opcuaJourney() {
  const scratch = await mkdtemp(join(tmpdir(), 'gasket-opcua-'))
  const h = await harness({ clockOffset: 0, pmGate: true })
  let upstream, receiver, gateway, port = 0, certificateFile, privateKeyFile
  let writes = 0
  let sourceAt = Date.now(), temperature = 22, quality = StatusCodes.Good
  let hold = false, loseAcknowledgment = true, deliveredCrossings = 0, queuedCrossing, lastResponse
  const setTemperature = (value, status = StatusCodes.Good, age = 0) => {
    temperature = value
    sourceAt = Date.now() - age
    quality = status
  }
  async function startSimulator() {
    upstream = new OPCUAServer({
      port, hostname: 'localhost', alternateHostname: ['127.0.0.1'], host: '127.0.0.1',
      resourcePath: '/opcua', allowAnonymous: true,
      securityModes: [MessageSecurityMode.SignAndEncrypt], securityPolicies: [SecurityPolicy.Basic256Sha256],
      serverCertificateManager: new OPCUACertificateManager({ rootFolder: join(scratch, 'simulator-pki'), automaticallyAcceptUnknownCertificate: true }),
      ...(certificateFile ? { certificateFile, privateKeyFile } : {}),
    })
    await upstream.initialize()
    upstream.on('request', request => { if (request.schema.name === 'WriteRequest') writes++ })
    const space = upstream.engine.addressSpace
    space.getOwnNamespace().addVariable({
      organizedBy: space.rootFolder.objects, nodeId, browseName: 'Temperature',
      dataType: 'Double', accessLevel: noWrites, userAccessLevel: noWrites, minimumSamplingInterval: 100,
      value: { timestamped_get: () => new DataValue({
        value: { dataType: DataType.Double, value: temperature }, sourceTimestamp: new Date(sourceAt), statusCode: quality,
      }) },
    })
    await upstream.start()
    port = upstream.endpoints[0].port
    certificateFile ??= upstream.certificateFile
    privateKeyFile ??= upstream.privateKeyFile
  }
  async function stopSimulator() {
    if (!upstream) return
    const server = upstream
    upstream = undefined
    await server.shutdown(0)
  }

  const config = join(scratch, 'gateway.json')
  function startGateway() {
    gateway = spawn(process.execPath, [command, 'run', config], { stdio: 'ignore' })
  }
  async function stopGateway(signal = 'SIGTERM') {
    if (!gateway || gateway.exitCode !== null || gateway.signalCode !== null) return
    const exited = once(gateway, 'exit')
    gateway.kill(signal)
    await exited
  }

  try {
    await startSimulator()
    const cert = join(scratch, 'simulator.der')
    await writeFile(cert, new X509Certificate(await readFile(certificateFile)).raw)
    const tokenFile = join(scratch, 'token')
    const tokenSha256 = (await exec(process.execPath, [command, 'keygen', tokenFile])).stdout.trim()
    const certificateSha256 = (await exec(process.execPath, [command, 'fingerprint', cert])).stdout.trim()
    const owner = await h.owner()
    await h.api('site.configure', owner, { name: 'Test oven plant', timezone: 'UTC' })
    const asset = (await h.api('asset.create', owner, { tag: 'OVEN', name: 'Cure oven', location: 'Production' })).id
    const meter = (await h.api('meter.create', owner, { asset, name: 'Oven temperature', kind: 'gauge', unit: '°C' })).id
    const checklist = (await h.api('checklist.create', owner, { name: 'Oven inspection', items: ['Inspect the heater'] })).id
    const schedule = (await h.api('schedule.create', owner, {
      asset, meter, checklist, title: 'Check high oven temperature', when: 'above', threshold: '80', resetAt: '75',
    })).id
    const page = `/app/assets/${asset}`
    const assetPage = async () => {
      const response = await h.raw(page, { cookie: owner })
      assert.equal(response.status, 200)
      return await response.text()
    }
    const meterView = async () => (await h.api(`assets/${asset}`, owner)).meters.find(row => row.id === meter)
    const orders = async () => (await h.api('work', owner)).filter(row => row.title === 'Check high oven temperature')
    const mapping = { meter, nodeId, certificateSha256, tokenSha256, staleAfterSeconds: 60 }
    await h.api('access.give', owner, { name: 'Test lead', role: 'lead', email: 'opcua-lead@example.test' })
    const lead = await h.signIn('opcua-lead@example.test')
    await h.api('opcua.map', lead, mapping, 403)
    assert.match(await assetPage(), /Map an OPC UA temperature tag/)
    assert.equal((await h.submit('opcua.map', owner, mapping, page)).searchParams.get('notice'), 'Saved.')
    const { id } = (await meterView()).opcua
    const waiting = await assetPage()
    assert.match(waiting, /Unknown<span[^>]+>OPC UA feed: Waiting for a sample/)
    assert.ok(waiting.includes(certificateSha256))
    const other = (await h.api('meter.create', owner, { asset, name: 'Other gauge', kind: 'gauge', unit: '°C' })).id
    assert.equal((await h.api('opcua.map', owner, { ...mapping, meter: other }, 409)).error, 'opcua_token_in_use')
    const leadView = (await h.api(`assets/${asset}`, lead)).meters.find(row => row.id === meter).opcua
    assert.equal(leadView.id, undefined)
    assert.equal(leadView.certificateSha256, undefined)
    const path = `/api/gasket/opcua/${id}`
    const token = await readFile(tokenFile, 'utf8')
    assert.equal((await h.raw(path, { body: {}, cookie: owner })).status, 401)
    assert.equal((await h.raw(path, { body: { nodeId: 'ns=1;s=OtherTag', certificateSha256 }, headers: { authorization: `Bearer ${token}` } })).status, 403)
    assert.equal((await h.raw(path, { body: { nodeId, certificateSha256: '0'.repeat(64) }, headers: { authorization: `Bearer ${token}` } })).status, 403)
    assert.equal((await h.raw('/api/gasket/work', { headers: { authorization: `Bearer ${token}` } })).status, 401)

    receiver = createServer(async (request, response) => {
      try {
        if (request.url !== path || request.method !== 'POST') return response.writeHead(404).end()
        const body = JSON.parse(await new Response(request).text())
        const crossing = body.value === '86.000000'
        if (crossing) queuedCrossing ??= body.sourceAt
        if (hold) return response.writeHead(503).end()
        const accepted = await h.raw(path, { body, headers: { authorization: request.headers.authorization } })
        const payload = await accepted.text()
        lastResponse = accepted.status
        if (crossing && accepted.ok) {
          deliveredCrossings++
          if (loseAcknowledgment) {
            loseAcknowledgment = false
            return response.writeHead(503).end()
          }
        }
        response.writeHead(accepted.status, { 'content-type': 'application/json' }).end(payload)
      } catch {
        response.writeHead(500).end()
      }
    })
    receiver.listen(0, '127.0.0.1')
    await once(receiver, 'listening')
    await writeFile(config, JSON.stringify({
      endpoint: `opc.tcp://127.0.0.1:${port}/opcua`,
      gasketOrigin: `http://127.0.0.1:${receiver.address().port}`, mappingId: id, nodeId,
      serverCertificate: cert, tokenFile, stateDir: join(scratch, 'state'), pollMs: 200,
    }))
    setTemperature(22)
    startGateway()
    const first = await eventually(async () => {
      const view = await meterView()
      return view.opcua.status === 'fresh' && view
    }, 'secure simulator reading reached the mapped meter')
    assert.equal(first.opcua.value, '22')
    assert.equal(first.readings[0].source_at, sourceAt)
    assert.match(await assetPage(), /22\s*°C.*OPC UA feed: Fresh/s)

    assert.equal((await h.setClockInstant(sourceAt + 61_000)).status, 204)
    assert.match(await assetPage(), /Unknown<span[^>]+>OPC UA feed: Stale/)
    await h.setClockInstant(Date.now())
    await stopSimulator()
    await eventually(async () => (await meterView()).opcua.status === 'disconnected', 'lost OPC UA connection reached the asset')
    assert.match(await assetPage(), /Unknown<span[^>]+>OPC UA feed: Disconnected/)
    assert.deepEqual(await orders(), [])

    setTemperature(91, StatusCodes.Good, 120_000)
    await startSimulator()
    await eventually(async () => (await meterView()).readings.some(row => row.value === '91' && row.quality === 'stale'), 'late reading was retained as stale')
    setTemperature(94, StatusCodes.Uncertain)
    await eventually(async () => (await meterView()).readings.some(row => row.value === '94' && row.quality === 'suspect'), 'uncertain reading was retained as suspect')
    assert.match(await assetPage(), /Unknown<span[^>]+>OPC UA feed: Source quality unavailable/)
    assert.deepEqual(await orders(), [])

    hold = true
    await h.setClockInstant(Date.now())
    setTemperature(86)
    await eventually(() => queuedCrossing === sourceAt, 'fresh threshold crossing was buffered locally')
    assert.equal((await meterView()).readings.some(row => row.value === '86'), false)
    await stopGateway('SIGKILL')
    hold = false
    startGateway()
    await eventually(() => deliveredCrossings >= 2, 'Gasket accepted a delivery and the retry after a lost acknowledgment')
    assert.equal(lastResponse, 200)
    const view = await meterView()
    const readings = view.readings.filter(row => row.value === '86')
    assert.equal(readings.length, 1)
    assert.deepEqual({ state: view.opcua.status, value: view.opcua.value, sourceAt: view.opcua.sourceAt },
      { state: 'fresh', value: '86', sourceAt: queuedCrossing })
    assert.equal(readings[0].source_status, StatusCodes.Good.value)
    assert.equal(readings[0].unit, '°C')
    const work = await orders()
    assert.equal(work.length, 1)
    const detail = await h.api(`work/${work[0].id}`, owner)
    assert.equal(detail.schedule_id, schedule)
    assert.equal(detail.trigger.id, readings[0].id)
    assert.equal(writes, 0)

    await stopGateway()
    const post = (mappingPath, credential, sourceAt, value, sourceStatus = StatusCodes.Good.value, observedAt = sourceAt) =>
      h.raw(mappingPath, {
        body: { nodeId, certificateSha256, kind: 'sample', observedAt, sourceAt, sourceStatus, value },
        headers: { authorization: `Bearer ${credential}` },
      })
    await h.setClockInstant(Date.now())
    assert.equal((await post(path, token, queuedCrossing, '86', StatusCodes.Uncertain.value, Date.now())).status, 200)
    assert.deepEqual((await meterView()).readings.filter(row => row.value === '86'), readings, 'a quality change retains the original sample once')

    const secondTokenFile = join(scratch, 'second-token')
    const secondDigest = (await exec(process.execPath, [command, 'keygen', secondTokenFile])).stdout.trim()
    const secondToken = await readFile(secondTokenFile, 'utf8')
    const otherMapping = await h.api('opcua.map', owner, { ...mapping, meter: other, tokenSha256: secondDigest })
    const otherPath = `/api/gasket/opcua/${otherMapping.id}`
    assert.equal((await post(otherPath, token, Date.now(), '86')).status, 401)
    const sustainedTitle = 'Check sustained high temperature'
    const sustained = (await h.api('schedule.create', owner, {
      asset, meter: other, checklist, title: sustainedTitle, when: 'above', threshold: '80', resetAt: '75', sustainMinutes: 1,
    })).id
    const firstAt = Math.ceil((Date.now() + 60_000) / 60_000) * 60_000 - 1000
    const sendAt = async (elapsed, value, status = 200) => {
      const taken = firstAt + elapsed
      await h.setClockInstant(taken)
      const result = await post(otherPath, secondToken, taken, value)
      assert.equal(result.status, status)
      return await result.json()
    }
    assert.deepEqual((await sendAt(0, '86')).created, [])
    assert.deepEqual((await sendAt(1000, '87')).created, [], 'a wall-clock minute boundary is only one second of sustain')
    const [sustainedWork] = (await sendAt(60_000, '88')).created
    assert.equal(sustainedWork.schedule, sustained)
    await h.api('workorder.cancel', owner, { workOrder: sustainedWork.id, reason: 'Test the next temperature cycle' })
    assert.deepEqual((await sendAt(60_200, '74')).created, [], 'a reset can follow firing within the same minute')
    assert.deepEqual((await sendAt(60_400, '89')).created, [])
    let revokedBeforeIssuance = false
    h.setPMHook(async phase => {
      if (phase !== 'before_occurrence') return
      await h.api('opcua.remove', owner, { mapping: otherMapping.id })
      revokedBeforeIssuance = true
    })
    assert.equal((await sendAt(120_400, '90', 409)).error, 'stale')
    assert.ok(revokedBeforeIssuance, 'the second sustained crossing reached the guarded work insert')
    assert.equal((await h.api('work', owner)).filter(row => row.title === sustainedTitle).length, 0)
    const otherMeter = (await h.api(`assets/${asset}`, owner)).meters.find(row => row.id === other)
    assert.ok(otherMeter.readings.some(row => row.value === '90'), 'the reading committed before revocation stays in history')

    const archiveView = await meterView()
    await h.stop()
    const archive = join(h.installation.root, 'exports', 'opcua.rer')
    await h.installation.rer('export', '--output', archive)
    const empty = await installation()
    try {
      await empty.rer('import', '--input', archive, '--yes')
      const restored = await harness({ vars: h.vars, installation: empty })
      try {
        const restoredOwner = await restored.signIn(h.vars.OWNER_EMAIL)
        assert.equal((await restored.raw('/setup', { cookie: restoredOwner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
        const replay = { nodeId, certificateSha256, kind: 'sample', observedAt: Date.now(),
          sourceAt: Date.now(), sourceStatus: StatusCodes.Good.value, value: '96' }
        assert.equal((await restored.raw(path, { body: replay, headers: { authorization: `Bearer ${token}` } })).status, 401)
        const restoredMeter = (await restored.api(`assets/${asset}`, restoredOwner)).meters.find(row => row.id === meter)
        assert.deepEqual(restoredMeter, { ...archiveView, opcua: { ...archiveView.opcua, status: 'disconnected', value: null } })
        assert.equal((await restored.api('work', restoredOwner)).filter(row => row.id === work[0].id).length, 1)
      } finally { await restored.close() }
    } finally { await empty.remove() }

    const reopened = await harness({ vars: h.vars, installation: h.installation })
    try {
      const reopenedOwner = await reopened.signIn(h.vars.OWNER_EMAIL)
      assert.equal((await reopened.submit('opcua.remove', reopenedOwner, { mapping: id }, page)).searchParams.get('notice'), 'Saved.')
      assert.equal((await reopened.raw(path, { body: {}, headers: { authorization: `Bearer ${token}` } })).status, 401)
      const kept = (await reopened.api(`assets/${asset}`, reopenedOwner)).meters.find(row => row.id === meter)
      assert.equal(kept.readings.filter(row => row.value === '86').length, 1)
    } finally { await reopened.close() }
  } finally {
    await stopGateway()
    if (receiver) {
      receiver.closeAllConnections()
      await new Promise(resolve => receiver.close(resolve))
    }
    await stopSimulator()
    await h.close()
    await rm(scratch, { force: true, recursive: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await opcuaJourney()
  console.log('INT-010 OPC UA gateway journey passed')
}
