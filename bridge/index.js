// 나르 ↔ Antibrow SDK. One JSON request per stdin line, one reply per stdout line.
// Lines with an "event" field (live view frames) are sent on their own.
import { closeSync, existsSync, openSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import {
  AntiDetectBrowser,
  defaultCacheDir,
  deleteProfile,
  getProfileDir,
  listProfileEntries,
  listProfiles,
  loadOrGeneratePersona,
  profileExists,
  readProfileMeta,
  updateProfile,
  writeProfileMeta,
} from 'anti-detect-browser'

/** @type {Map<string, {result: any, startTime: number, proxy: string, viewUrl: string, paused: boolean, pausers?: any[], watch?: any}>} */
const sessions = new Map()
let sdk // one AntiDetectBrowser per API key
let sdkKey = ''

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')

function browserFor(key) {
  if (!key) throw new Error('Antibrow API 키를 먼저 넣어 주세요')
  if (!sdk || sdkKey !== key) {
    sdk = new AntiDetectBrowser({ key, telemetry: false })
    sdkKey = key
  }
  return sdk
}

const entryOf = (name) => listProfileEntries(defaultCacheDir()).find((e) => e.name === name)

// The folder of a profile, with its identity record written down. A folder made
// by an old SDK has none yet; asking for it by name gives it one.
function dirOf(name) {
  const entry = entryOf(name)
  if (!entry) throw new Error('프로필이 없습니다')
  return entry.origin === 'legacy' ? getProfileDir(name) : entry.dir
}

// The proxy is kept in the SDK's own record of the profile, the same place the
// Antibrow desktop app keeps it.
function proxyOf(entry) {
  const binding = entry && readProfileMeta(entry.dir)?.proxy
  return binding?.kind === 'url' ? binding.url : ''
}

function list() {
  const entries = new Map(listProfileEntries(defaultCacheDir()).map((e) => [e.name, e]))
  const names = new Set([...entries.keys(), ...sessions.keys()])
  const profiles = [...names].map((name) => {
    const s = sessions.get(name)
    return {
      name,
      running: !!s,
      paused: !!s?.paused,
      startTime: s?.startTime ?? 0,
      proxy: s ? s.proxy : proxyOf(entries.get(name)),
      viewUrl: s?.viewUrl ?? '',
    }
  })
  return { profiles }
}

// Chromium on Windows keeps <profile>/user-data/lockfile open while the profile
// is open. The SDK's own check looks for a Linux-only SingletonLock, so on Windows
// a second launch is not stopped: Chromium hands it to the browser already open,
// which opens one more window, and the new process exits.
function openElsewhere(entry) {
  const lock = entry && join(entry.dir, 'user-data', 'lockfile')
  if (!lock || !existsSync(lock)) return false
  try {
    closeSync(openSync(lock, 'r+'))
    return false
  } catch (e) {
    return e.code === 'EBUSY' || e.code === 'EPERM'
  }
}

/** @type {Map<string, Promise<object>>} launches still under way, by profile */
const starting = new Map()

function start(params) {
  // a second start of the same profile waits for the first instead of launching again
  const name = params.profile
  if (!starting.has(name)) {
    starting.set(name, launch(params).finally(() => starting.delete(name)))
  }
  return starting.get(name)
}

async function launch({ profile, headless, key }) {
  if (!profile) throw new Error('프로필 이름이 없습니다')
  if (sessions.has(profile)) return {}
  const entry = entryOf(profile)
  if (openElsewhere(entry)) {
    throw new Error('이 프로필은 이미 다른 창에서 열려 있습니다 (Antibrow 앱이나 나르를 다시 켜기 전에 띄운 창). 그 창을 닫고 다시 시작해 주세요')
  }
  const proxy = proxyOf(entry)
  // liveView registers the session with the SDK's Live View page (paid plans);
  // on the free plan the SDK leaves it out and the launch still goes ahead.
  const result = await browserFor(key).launch({
    profile,
    label: profile,
    headless: !!headless,
    proxy: proxy || undefined,
    // last time's tabs are not reopened: a profile that was once left with two
    // windows would otherwise come back with two every time
    restoreTabs: false,
    liveView: { quality: 60, everyNthFrame: 2 },
  })
  const s = {
    result,
    startTime: Math.floor(Date.now() / 1000),
    proxy,
    viewUrl: result.liveView?.viewUrl ?? '',
    paused: false,
  }
  sessions.set(profile, s)
  result.context.on('close', () => {
    if (sessions.get(profile) === s) sessions.delete(profile)
  })
  return {}
}

const BAD_NAME = /[\\/:*?"<>|\x00-\x1f]/

async function rename({ profile, name, key }) {
  name = String(name ?? '').trim()
  if (!name) throw new Error('새 이름을 입력해 주세요')
  if (BAD_NAME.test(name)) throw new Error('이름에 \\ / : * ? " < > | 는 쓸 수 없습니다')
  if (name === profile) return {}
  if (sessions.has(profile)) throw new Error('켜져 있는 프로필은 이름을 바꿀 수 없습니다. 먼저 정지해 주세요')
  if (profileExists(name)) throw new Error('같은 이름의 프로필이 이미 있습니다')
  const dir = dirOf(profile)
  const meta = readProfileMeta(dir)
  if (meta.origin === 'server') {
    if (!key) throw new Error('클라우드 프로필의 이름을 바꾸려면 API 키가 필요합니다')
    await updateProfile({ key, id: meta.id, name })
  }
  writeProfileMeta(dir, { ...meta, name })
  return {}
}

// Pausing stops every page's scripts where they are, the way a debugger does:
// timers, animations and page code wait until it is resumed. The window stays
// open. The pause lasts as long as these debugger sessions stay attached.
async function pause({ profile }) {
  const s = sessions.get(profile)
  if (!s) throw new Error('꺼져 있습니다')
  if (s.paused) return {}
  s.pausers = []
  for (const page of s.result.context.pages()) {
    const cdp = await s.result.context.newCDPSession(page)
    await cdp.send('Debugger.enable')
    await cdp.send('Debugger.pause')
    s.pausers.push(cdp)
  }
  s.paused = true
  return {}
}

async function resume({ profile }) {
  const s = sessions.get(profile)
  if (!s) throw new Error('꺼져 있습니다')
  for (const cdp of s.pausers ?? []) {
    await cdp.send('Debugger.resume').catch(() => {})
    await cdp.send('Debugger.disable').catch(() => {})
    await cdp.detach().catch(() => {})
  }
  s.pausers = []
  s.paused = false
  return {}
}

function setProxy({ profile, proxy }) {
  const dir = dirOf(profile)
  const { proxy: _old, ...meta } = readProfileMeta(dir) ?? {}
  writeProfileMeta(dir, proxy ? { ...meta, proxy: { kind: 'url', url: proxy } } : meta)
  return {}
}

async function stop({ profile }) {
  const s = sessions.get(profile)
  if (!s) return {}
  sessions.delete(profile)
  await stopWatch(s)
  await s.result.browser.close()
  return {}
}

function create({ profile }) {
  if (!profile) throw new Error('프로필 이름이 없습니다')
  if (profileExists(profile)) throw new Error('같은 이름의 프로필이 이미 있습니다')
  // the folder and its fingerprint are made now, not at the first start
  loadOrGeneratePersona(getProfileDir(profile))
  return {}
}

async function remove({ profile, key }) {
  if (sessions.has(profile)) throw new Error('켜져 있는 프로필은 삭제할 수 없습니다. 먼저 정지해 주세요')
  const entry = entryOf(profile)
  if (!entry) throw new Error('프로필이 없습니다')
  if (entry.origin === 'server') {
    if (!key) throw new Error('클라우드 프로필을 지우려면 API 키가 필요합니다')
    await deleteProfile({ key, name: profile })
  }
  rmSync(entry.dir, { recursive: true, force: true })
  return {}
}

// Live view inside 나르: the browser's own screencast over the SDK's CDP connection.
async function watch({ profile }) {
  const s = sessions.get(profile)
  if (!s) throw new Error('꺼져 있습니다')
  if (s.watch) return {}
  const { context } = s.result
  const page = context.pages().at(-1) ?? s.result.page
  const cdp = await context.newCDPSession(page)
  cdp.on('Page.screencastFrame', (frame) => {
    send({ event: 'frame', profile, data: frame.data })
    cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: 760, maxHeight: 480, everyNthFrame: 2 })
  s.watch = cdp
  // a still page sends no frames, so show what is there now
  page
    .screenshot({ type: 'jpeg', quality: 55 })
    .then((buf) => s.watch === cdp && send({ event: 'frame', profile, data: buf.toString('base64') }))
    .catch(() => {})
  return {}
}

async function stopWatch(s) {
  const cdp = s?.watch
  if (!cdp) return
  s.watch = undefined
  await cdp.send('Page.stopScreencast').catch(() => {})
  await cdp.detach().catch(() => {})
}

async function unwatch({ profile }) {
  await stopWatch(sessions.get(profile))
  return {}
}

// 나르 is closing: close every browser it started, so none is left open behind it.
async function stopAll() {
  await Promise.all([...sessions.keys()].map((profile) => stop({ profile }).catch(() => {})))
  return {}
}

const methods = {
  stopAll,
  ping: () => ({ ok: true }),
  list,
  start,
  stop,
  create,
  delete: remove,
  rename,
  pause,
  resume,
  setProxy,
  watch,
  unwatch,
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch (e) {
    send({ id: 0, ok: false, error: String(e) })
    return
  }
  try {
    const run = methods[msg.method]
    if (!run) throw new Error('unknown method: ' + msg.method)
    send({ id: msg.id, ok: true, result: await run(msg.params || {}) })
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))
    const code = err.name === 'ConcurrencyLimitError' || /concurrency/i.test(err.message) ? 'concurrency' : ''
    send({ id: msg.id, ok: false, error: err.message, code })
  }
})
