// Drives the bridge against a stand-in Antibrow server, with the real SDK, in a
// throwaway home folder. Nothing here reaches antibrow.com or starts a browser.
//
// The SDK is not installed in the repo. Run it from a folder that has it:
//   copy bridge/*.js and this file next to a node_modules with anti-detect-browser
//   node --test paid.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const KEY = 'test-key'
const backend = { proxies: new Map(), plan: 'pro', next: 1 }
let server, url

const device = (os) => ({
  os,
  ua: os === 'android' ? 'Mozilla/5.0 (Linux; Android 10; K) Chrome/{major}.0.0.0 Mobile Safari/537.36' : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/{major}.0.0.0 Safari/537.36',
  model: os === 'android' ? 'Pixel 9' : undefined,
  navigator: { platform: 'x', hardwareConcurrency: 6, deviceMemory: 16, uaData: { platformVersion: '15.0.0' } },
  screen: { width: 411, height: 923, devicePixelRatio: 2.625 },
  webgl: { unmaskedVendor: 'ARM', unmaskedRenderer: 'Mali-G715' },
})

async function answer(req, res) {
  const path = new URL(req.url, url).pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks)
  const body = raw.length && req.headers['content-type']?.includes('json') ? JSON.parse(raw) : {}
  const send = (code, v = {}, headers = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json', ...headers })
    res.end(Buffer.isBuffer(v) ? v : JSON.stringify(v))
  }
  const [, , what] = path
  if (what === 'config') {
    return send(200, { brand: { name: 't' }, kernelManifestUrl: '', appVersionsUrl: '', recipeRegistryUrl: '',
      features: { cloudSync: true, team: true, share: true, managedProxy: true, liveView: true, realDevices: true, emailLogin: true } })
  }
  if (req.headers.authorization !== `Bearer ${KEY}`) return send(401)
  if (what === 'account') return send(200, { email: 'someone@example.com', plan: 'pro', expiresAt: '2027-01-01', concurrency: 20, syncEnabled: true, profileLimit: 50, profileCount: 0, profileRemaining: 1 })
  if (what === 'devices') return backend.plan === 'free' ? send(403, { error: 'paid plan required' }) : send(200, { device: device(new URL(req.url, url).searchParams.get('os')) })
  if (what === 'proxies') {
    if (req.method === 'GET') return send(200, { proxies: [...backend.proxies.values()], quota: { limit: 10, usedThisMonth: 2, remaining: 8, holdCount: backend.proxies.size, holdCap: 5 } })
    if (body.action === 'release') backend.proxies.delete(body.proxyId)
    if (body.action === 'swap') backend.proxies.delete(body.proxyId)
    if (body.action === 'release') return send(200)
    const proxy = { id: `px-${backend.next++}`, protocol: 'relay', status: 'active' }
    backend.proxies.set(proxy.id, proxy)
    return send(200, { proxy })
  }
  send(404)
}

// One computer: its own home and temp folder, and a bridge running in it.
function computer() {
  const home = mkdtempSync(join(tmpdir(), 'mma-paid-'))
  mkdirSync(join(home, 'tmp'))
  const child = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'index.js')], {
    env: { ...process.env, USERPROFILE: home, HOME: home, TEMP: join(home, 'tmp'), TMP: join(home, 'tmp'), TMPDIR: join(home, 'tmp'), ANTI_DETECT_BROWSER_SERVER: url, ANTIBROW_TELEMETRY: '0' },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const waiting = new Map()
  let n = 0
  createInterface({ input: child.stdout }).on('line', (l) => {
    let m
    try { m = JSON.parse(l) } catch { return }
    waiting.get(m.id)?.(m)
  })
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++n
    waiting.set(id, (m) => (m.ok ? resolve(m.result) : reject(new Error(m.error))))
    child.stdin.write(JSON.stringify({ id, method, params: { key: KEY, ...params } }) + '\n')
  })
  const c = { home, call, row: async (name) => (await call('list')).profiles.find((p) => p.name === name), close: () => { child.kill(); rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } }
  machines.push(c)
  return c
}
const machines = []

before(async () => {
  server = createServer((q, s) => answer(q, s).catch((e) => { s.writeHead(500); s.end(String(e)) }))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${server.address().port}`
})
after(() => {
  for (const m of machines) m.close()
  server.close()
})

test('the plan is shown without the email, and a license from the old plan is dropped', async () => {
  const c = computer()
  const id = createHash('sha256').update(`${KEY}|${url}`).digest('hex').slice(0, 16)
  const file = join(c.home, 'tmp', 'anti-detect-browser', `license-${id}.json`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ token: 'old', exp: 4e9, mi: 1, sync: false }))
  const a = await c.call('account')
  assert.equal(a.plan, 'pro')
  assert.equal(a.concurrency, 20)
  assert.ok(!JSON.stringify(a).includes('example.com'))
  assert.ok(!existsSync(file))

  writeFileSync(file, JSON.stringify({ token: 'new', exp: 4e9, mi: 20, sync: true }))
  await c.call('account')
  assert.ok(existsSync(file), 'a license that matches the plan stays')
})

test('a real device becomes the profile, and its copy gets another real one', async () => {
  const c = computer()
  for (const kind of ['android', 'desktop']) {
    const fingerprint = { device: kind, real: true, hardware: 'real', kernel: '151' }
    const d = await c.call('draft', { fingerprint })
    assert.equal(d.identity.device, kind)
    assert.equal(d.identity.gpu, 'Mali-G715')
    assert.equal(d.identity.cores, 6)
    assert.equal(d.identity.real, true)
    await c.call('create', { profile: kind, persona: d.persona, fingerprint })
    assert.equal((await c.call('info', { profile: kind })).identity.real, true)
  }
  await c.call('duplicate', { profile: 'android', name: 'android 2' })
  const copy = (await c.call('info', { profile: 'android 2' })).identity
  assert.equal(copy.model, 'Pixel 9')
  assert.equal(copy.real, true)

  backend.plan = 'free'
  await assert.rejects(c.call('draft', { fingerprint: { device: 'android', real: true, kernel: '151' } }), /유료 요금제/)
  backend.plan = 'pro'
})

test('managed proxies are claimed, bound, swapped for their profiles and released', async () => {
  const c = computer()
  const { id } = await c.call('claimProxy')
  await c.call('create', { profile: 'm', proxy: `managed://${id}` })
  assert.equal((await c.row('m')).proxy, `managed://${id}`)
  let list = await c.call('managedProxies')
  assert.deepEqual(list.proxies[0].usedBy, ['m'])
  assert.equal(list.quota.remaining, 8)
  await assert.rejects(c.call('releaseProxy', { id }), /쓰는 프로필/)

  const next = await c.call('swapProxy', { id })
  assert.equal((await c.row('m')).proxy, `managed://${next.id}`)
  await c.call('setProxy', { profile: 'm', proxy: '' })
  await c.call('releaseProxy', { id: next.id })
  assert.equal((await c.call('managedProxies')).proxies.length, 0)
})

test('without a key, and with a wrong one, the reason is said', async () => {
  const c = computer()
  await assert.rejects(c.call('account', { key: '' }), /API 키를 먼저/)
  await assert.rejects(c.call('account', { key: 'bad' }), /API 키가 맞지/)
})

test('a proxy is handed to the launch the way the SDK takes it', async () => {
  const { proxyOptions } = await import('./files.js')
  assert.deepEqual(proxyOptions('managed://abc'), { proxyId: 'abc' })
  assert.deepEqual(proxyOptions('http://203.0.113.1:80'), { proxy: 'http://203.0.113.1:80' })
  assert.deepEqual(proxyOptions(''), {})
})

test('an Android phone is always a real one', async () => {
  const c = computer()
  const d = await c.call('draft', { fingerprint: { device: 'android', kernel: '151' } })
  assert.equal(d.identity.real, true)
  assert.equal(d.identity.model, 'Pixel 9')
  // no version given: the newest one an Android phone can run on, from the catalogue
  const build = { downloadUrl: 'https://download.antibrow.com/x.zip', exeRelPath: 'chrome.exe', build: '2026-12-13', sourceVersion: '159.0.0.0' }
  const versions = ['159', '150'].map((version) => ({ version, label: `Chrome ${version}`, platforms: { win32: build, darwin: build, linux: build } }))
  writeFileSync(join(c.home, '.anti-detect-browser', 'kernel-catalog-cache.json'), JSON.stringify(versions))
  await c.call('create', { profile: '안드로이드 복제#1', fingerprint: { device: 'android', real: true } })
  const row = await c.row('안드로이드 복제#1')
  assert.equal(row.device, 'android')
  assert.equal(row.kernel, '159')
})

test('the list says which proxy a profile starts with next', async () => {
  const c = computer()
  await c.call('create', { profile: 'p', proxy: 'http://203.0.113.1:80', fingerprint: { device: 'desktop', hardware: 'host' } })
  assert.equal((await c.row('p')).nextProxy, 'http://203.0.113.1:80')
})

test('quick profiles each get a real machine, and none is made up without one', async () => {
  const c = computer()
  const fingerprint = { device: 'desktop', hardware: 'real', real: true, screenScale: '', kernel: '' }
  for (const n of [1, 2, 3]) {
    const profile = `복제#${n}`
    await c.call('create', { profile, fingerprint, canvasNoise: true, proxy: '' })
    const { identity } = await c.call('info', { profile })
    assert.equal(identity.real, true)
    assert.equal(identity.gpu, 'Mali-G715')
  }
  const personas = readdirSync(c.home, { recursive: true }).filter((f) => basename(f) === 'persona.json')
  assert.equal(personas.length, 3)
  assert.equal(new Set(personas.map((f) => JSON.stringify(JSON.parse(readFileSync(join(c.home, f))).seed))).size, 3)

  backend.plan = 'free'
  await assert.rejects(c.call('create', { profile: '복제#4', fingerprint }), /유료 요금제/)
  backend.plan = 'pro'
  assert.equal(await c.row('복제#4'), undefined)
})

test('nothing of a session is sent to Antibrow', () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'index.js'), 'utf8')
  assert.doesNotMatch(source, /liveView/)
})

test('a profile is never synced with the cloud', () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'index.js'), 'utf8')
  const launch = source.slice(source.indexOf('.launch({'), source.indexOf('const s = {', source.indexOf('.launch({')))
  assert.match(launch, /userDataDir: entry\?\.dir,\s+sync: false,/)
})

test('a proxy that does not answer is named with the reason', async () => {
  const c = computer()
  await c.call('create', { profile: 'p', proxy: 'http://kim:pw@127.0.0.1:1', fingerprint: { device: 'desktop', hardware: 'host' } })
  const check = await c.call('checkProfile', { profile: 'p' })
  assert.equal(check.ok, false)
  assert.equal(check.host, 'kim@127.0.0.1:1')
  assert.ok(check.error && !check.error.includes('pw'))
  assert.equal((await c.row('p')).check.ok, false)
})

test('profile settings are read from mma.json, and from gnar.json of older versions', async () => {
  const { readSettings, writeSettings } = await import('./files.js')
  const dir = mkdtempSync(join(tmpdir(), 'mma-settings-'))
  try {
    writeFileSync(join(dir, 'gnar.json'), JSON.stringify({ note: 'old' }))
    assert.equal(readSettings(dir).note, 'old')
    writeSettings(dir, { note: 'new' })
    assert.equal(existsSync(join(dir, 'mma.json')), true)
    assert.equal(readSettings(dir).note, 'new')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
