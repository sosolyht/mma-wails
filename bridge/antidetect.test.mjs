// Antidetect 로컬 API 를 흉내 내는 서버로 antidetect.js 를 시험한다.
//   node --test antidetect.test.mjs
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'

const log = []
let reply = () => ({ status: 200, body: {} })
let server

before(async () => {
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const entry = { method: req.method, path: req.url, key: req.headers['x-api-key'], body: raw ? JSON.parse(raw) : undefined }
      log.push(entry)
      const { status, body } = reply(entry)
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  process.env.ANTIDETECT_URL = `http://127.0.0.1:${server.address().port}`
  process.env.MMA_DATA_DIR = mkdtempSync(join(tmpdir(), 'mma-ad-'))
})
after(() => server.close())
beforeEach(() => {
  log.length = 0
  reply = () => ({ status: 200, body: {} })
})

const load = () => import('./antidetect.js')

test('proxyBody turns a proxy URL into the API object', async () => {
  const { proxyBody } = await load()
  assert.deepEqual(proxyBody('http://u%40x:p%3Aw@1.2.3.4:8080'), { mode: 'custom', scheme: 'http', host: '1.2.3.4', port: 8080, username: 'u@x', password: 'p:w' })
  assert.deepEqual(proxyBody(''), { mode: 'none' })
  assert.throws(() => proxyBody('ftp://1.2.3.4:21'), /지원하지 않는 프록시/)
})

test('overridesFor sets what the proxy and device call for', async () => {
  const { overridesFor } = await load()
  const pc = overridesFor({ device: 'desktop', proxy: '' })
  assert.equal(pc.os, 'windows')
  assert.equal(pc.timezone, 'Asia/Seoul')
  const phone = overridesFor({ device: 'android', deviceModel: 'pixel-9', proxy: 'http://h:1', canvasNoise: false })
  assert.equal(phone.os, 'android')
  assert.equal(phone.deviceModel, 'pixel-9')
  assert.equal(phone.timezone, undefined) // the proxy's IP decides
  assert.equal(phone.canvasMode, 'real')
})

test('errors carry the API code and a Korean message', async () => {
  const { call } = await load()
  reply = () => ({ status: 402, body: { code: 'INSUFFICIENT_POINTS' } })
  await assert.rejects(call('GET', '/profile/list', { key: 'k' }), (e) => e.code === 'INSUFFICIENT_POINTS' && /포인트/.test(e.message))
  reply = () => ({ status: 429, body: { code: 'RATE_LIMITED' } })
  await assert.rejects(call('GET', '/profile/list', { key: 'k' }), (e) => e.name === 'ConcurrencyLimitError')
  await assert.rejects(call('GET', '/profile/list', { key: '' }), /API 키/)
})

test('the profile list is asked for once and takes changes without asking again', async (t) => {
  const { listProfiles, patchProfile, forgetProfiles } = await load()
  forgetProfiles()
  reply = () => ({ status: 200, body: { profiles: [{ id: 'prof_1', name: 'a' }] } })
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  await listProfiles('k')
  t.mock.timers.setTime(24 * 60 * 60 * 1000) // 하루가 지나도 다시 받지 않는다
  await listProfiles('k')
  assert.equal(log.filter((l) => l.path === '/api/v1/profile/list').length, 1)
  await patchProfile('k', 'prof_1', { tags: ['x'] })
  assert.deepEqual((await listProfiles('k'))[0].tags, ['x'])
  assert.equal(log.filter((l) => l.path === '/api/v1/profile/list').length, 1)
  assert.equal(log[0].key, 'k')
})

test('a failed list is not asked for again right away', async () => {
  const { listProfiles, forgetProfiles } = await load()
  forgetProfiles()
  reply = () => ({ status: 502, body: {} })
  await assert.rejects(listProfiles('k'), /502/)
  await assert.rejects(listProfiles('k'), /502/)
  assert.equal(log.length, 1)
})

test('findProfile looks once more for a name the kept list lacks', async () => {
  const { findProfile, forgetProfiles } = await load()
  forgetProfiles()
  let n = 0
  reply = () => ({ status: 200, body: { profiles: n++ === 0 ? [] : [{ id: 'prof_2', name: 'b' }] } })
  assert.equal((await findProfile('k', 'b')).id, 'prof_2')
  assert.equal(log.length, 2)
})

test('lookups at the same time share one list call', async () => {
  const { findProfile, createProfile, deleteProfile, forgetProfiles } = await load()
  forgetProfiles()
  reply = (r) => {
    if (r.method === 'POST') return { status: 200, body: { profile: { id: 'prof_c' } } }
    return { status: 200, body: { profiles: [{ id: 'prof_a', name: 'a' }, { id: 'prof_b', name: 'b' }] } }
  }
  const found = await Promise.all([findProfile('k', 'a'), findProfile('k', 'b'), findProfile('k', 'a')])
  assert.deepEqual(found.map((p) => p.id), ['prof_a', 'prof_b', 'prof_a'])
  await createProfile('k', { name: 'c', device: 'desktop', proxy: '' })
  await deleteProfile('k', 'prof_a')
  assert.equal((await findProfile('k', 'c')).id, 'prof_c')
  assert.equal(log.filter((l) => l.path === '/api/v1/profile/list').length, 1)
})

test('profiles are made one at a time', async () => {
  const { createProfile } = await load()
  reply = () => ({ status: 200, body: { profile: { id: 'prof_q' } } })
  await Promise.all(['x', 'y'].map((name) => createProfile('k', { name, device: 'desktop', proxy: '' })))
  assert.deepEqual(log.map((l) => l.method), ['POST', 'PATCH', 'POST', 'PATCH'])
})

test('createProfile makes it, sets the identity and proxy, and undoes a failed second step', async () => {
  const { createProfile } = await load()
  reply = (r) => (r.method === 'POST' ? { status: 200, body: { profile: { id: 'prof_9' } } } : { status: 200, body: {} })
  const made = await createProfile('k', { name: 'n', device: 'android', group: 'g', tags: ['t'], proxy: 'http://h:1' })
  assert.equal(made.id, 'prof_9')
  assert.ok(made.deviceModel)
  const patch = log.find((l) => l.method === 'PATCH')
  assert.equal(patch.path, '/api/v1/profile/prof_9')
  assert.equal(patch.body.fingerprintOverrides.os, 'android')
  assert.equal(patch.body.proxy.host, 'h')

  log.length = 0
  reply = (r) => (r.method === 'PATCH' ? { status: 500, body: { error: 'boom' } } : { status: 200, body: { profile: { id: 'prof_8' } } })
  await assert.rejects(createProfile('k', { name: 'n2', device: 'desktop', proxy: '' }), /boom/)
  assert.deepEqual(log.map((l) => l.method), ['POST', 'PATCH', 'DELETE'])
})

test('recreateProfile deletes and makes the same profile again', async () => {
  const { recreateProfile, forgetProfiles } = await load()
  const { writeSettings, readSettings } = await import('./files.js')
  forgetProfiles()
  writeSettings('w', { device: 'desktop', proxy: 'http://h:2', appliedProxy: 'http://old:1' })
  reply = (r) => {
    if (r.path.endsWith('/profile/list')) return { status: 200, body: { profiles: [{ id: 'prof_old', name: 'w', group: 'g', tags: ['t'] }] } }
    if (r.method === 'POST') return { status: 200, body: { profile: { id: 'prof_new' } } }
    return { status: 200, body: {} }
  }
  await recreateProfile('k', 'w')
  assert.deepEqual(log.map((l) => `${l.method} ${l.path.replace('/api/v1', '')}`), ['GET /profile/list', 'DELETE /profile/prof_old', 'POST /profile/create', 'PATCH /profile/prof_new'])
  assert.equal(log[2].body.group, 'g')
  assert.equal(readSettings('w').appliedProxy, 'http://h:2')
})
