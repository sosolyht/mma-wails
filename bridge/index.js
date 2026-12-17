// 병무청 ↔ Antibrow SDK. One JSON request per stdin line, one reply per stdout line.
// Lines with an "event" field (live view frames) are sent on their own.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { createInterface } from 'node:readline'
import {
  AntiDetectBrowser,
  defaultCacheDir,
  defaultKernelVersion,
  deleteProfile,
  exportProfileArchiveAsync,
  fetchRealDevice,
  generatePersona,
  getProfileDir,
  importProfileArchive,
  isKernelInstalled,
  kernelSupportsAndroid,
  kernelsForPlatform,
  listProfileEntries,
  loadOrGeneratePersona,
  probeProxyExit,
  profileExists,
  readPersona,
  readProfileMeta,
  refreshKernelVersions,
  setProfileKernelVersion,
  updateProfile,
  writePersona,
  writeProfileMeta,
} from 'anti-detect-browser'
import {
  account,
  claimProxy,
  managedProxies,
  releaseProxy,
  swapProxy,
  withTicket,
} from './paid.js'
import { dirOf, entryOf, managedId, openElsewhere, proxyOf, proxyOptions, proxyToBinding, readSettings, writeSettings } from './files.js'
import { warm as runWarm } from './warm.js'
import { RANDOM_KEYWORDS } from './keywords.js'
import { arrangeHeadedWindows } from './window-tile.js'

/** @type {Map<string, {result: any, startTime: number, proxy: string, paused: boolean, headed?: boolean, pausers?: any[], watch?: any}>} */
const sessions = new Map()
/** @type {Map<string, AbortController>} */
const warmAborts = new Map()
let sdk // one AntiDetectBrowser per API key
let sdkKey = ''
/** @type {ReturnType<typeof setTimeout> | null} */
let arrangeTimer = null

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')

function scheduleArrangeWindows() {
  if (arrangeTimer) clearTimeout(arrangeTimer)
  arrangeTimer = setTimeout(() => {
    arrangeTimer = null
    const headed = [...sessions.values()]
      .filter((s) => s.headed && s.result?.context)
      .map((s) => s.result)
    arrangeHeadedWindows(headed).catch(() => {})
  }, 280)
}

function browserFor(key) {
  if (!key) throw new Error('Antibrow API 키를 먼저 넣어 주세요')
  if (!sdk || sdkKey !== key) {
    sdk = new AntiDetectBrowser({ key, telemetry: false })
    sdkKey = key
  }
  return sdk
}

const isRunning = (name) => sessions.has(name) || starting.has(name)

// 프록시 확인 결과를 기억하는 이름. Go의 labelOf와 같다: "아이디@주소:포트" 또는 "주소:포트".
// 주소가 같고 아이디만 다른 프록시는 나가는 IP가 다르므로 따로 기억한다. 비밀번호는 넣지 않는다.
function hostOf(url) {
  try {
    if (!url) return ''
    const u = new URL(url)
    return u.username ? `${decodeURIComponent(u.username)}@${u.host}` : u.host
  } catch {
    return ''
  }
}

// What the screen shows of an identity. With the host's hardware the kernel
// reports this computer's own GPU, cores and memory, so those are not listed.
function identity(p, real) {
  if (!p) return null
  const host = (p.os ?? 'windows') === 'windows' && p.hardware === 'host' && p.deviceType !== 'android'
  return {
    kernel: String(p.kernelVersion ?? p.chromeMajor ?? ''),
    device: p.deviceType ?? 'desktop',
    os: p.os ?? 'windows',
    hardware: host ? 'host' : 'generated',
    hostScreen: !!p.hostScreen || host,
    screen: !p.hostScreen && !host && p.screenW && p.screenH ? `${p.screenW}×${p.screenH}` : '',
    dpr: p.devicePixelRatio ?? 0,
    gpu: host ? '' : (p.gpuRenderer ?? ''),
    cores: host ? 0 : (p.hardwareConcurrency ?? 0),
    memory: host ? 0 : (p.deviceMemory ?? 0),
    ua: p.ua ?? '',
    languages: p.languagesPending ? [] : (p.languages ?? []),
    model: p.androidModel ?? '',
    androidVersion: p.androidOsMajor ?? 0,
    real: !!real,
  }
}

function list() {
  const entries = new Map(listProfileEntries(defaultCacheDir()).map((e) => [e.name, e]))
  const names = new Set([...entries.keys(), ...sessions.keys()])
  const profiles = [...names].map((name) => {
    const s = sessions.get(name)
    const entry = entries.get(name)
    const meta = (entry && readProfileMeta(entry.dir)) || {}
    const settings = entry ? readSettings(entry.dir) : {}
    const persona = entry && readPersona(entry.dir)
    const proxy = s ? s.proxy : proxyOf(entry)
    // a check of another proxy says nothing about this one
    const geo = settings.geo && settings.geo.host === hostOf(proxy) ? settings.geo : undefined
    return {
      name,
      running: !!s,
      paused: !!s?.paused,
      startTime: s?.startTime ?? 0,
      proxy,
      nextProxy: proxyOf(entry),
      group: meta.group ?? '',
      tags: meta.tags ?? [],
      note: settings.note ?? '',
      kernel: persona ? String(persona.kernelVersion ?? '') : '',
      device: persona?.deviceType ?? 'desktop',
      check: geo ? { ok: geo.ok, ip: geo.ip ?? '', countryCode: geo.countryCode ?? '', country: geo.country ?? '', city: geo.city ?? '', latencyMs: geo.latencyMs ?? 0, at: geo.at ?? 0, error: geo.error ?? '' } : null,
    }
  })
  return { profiles }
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
  dirOf(profile) // gives a folder of an old SDK its record
  const entry = entryOf(profile)
  if (openElsewhere(entry)) {
    throw new Error('이 프로필은 이미 다른 창에서 열려 있습니다 (Antibrow 앱이나 병무청을 다시 켜기 전에 띄운 창). 그 창을 닫고 다시 시작해 주세요')
  }
  const proxy = proxyOf(entry)
  const settings = entry ? readSettings(entry.dir) : {}
  const headed = !headless
  const result = await browserFor(key).launch({
    profile,
    label: profile,
    headless: !!headless,
    // Profiles stay on this computer. Left to itself, a paid plan goes by name: a
    // profile sharing its name with one in Antibrow's cloud would have its
    // browser data replaced at the start, and be uploaded at the end.
    userDataDir: entry?.dir,
    sync: false,
    ...proxyOptions(proxy),
    canvasNoise: settings.canvasNoise === false ? false : undefined,
    followExitLanguage: settings.followExitLanguage ? true : undefined,
    // last time's tabs are not reopened: a profile that was once left with two
    // windows would otherwise come back with two every time
    restoreTabs: false,
  })
  const s = {
    result,
    startTime: Math.floor(Date.now() / 1000),
    proxy,
    paused: false,
    headed,
  }
  sessions.set(profile, s)
  result.context.on('close', () => {
    if (sessions.get(profile) === s) sessions.delete(profile)
    if (headed) scheduleArrangeWindows()
  })
  if (headed) scheduleArrangeWindows()
  // the proxy is tried now, without holding up the start, so a dead one is said.
  // An Antibrow one takes a ticket for that, so it is tried only while unknown.
  if (proxy && entry && (!managedId(proxy) || settings.geo?.host !== hostOf(proxy))) {
    checkProfile({ profile, key })
      .catch((e) => ({ ok: false, host: hostOf(proxy), error: String(e?.message ?? e) }))
      .then((check) => send({ event: 'check', profile, check }))
  }
  return {}
}

const BAD_NAME = /[\\/:*?"<>|\x00-\x1f]/

async function rename({ profile, name, key }) {
  name = String(name ?? '').trim()
  if (!name) throw new Error('새 이름을 입력해 주세요')
  if (BAD_NAME.test(name)) throw new Error('이름에 \\ / : * ? " < > | 는 쓸 수 없습니다')
  if (name === profile) return {}
  if (isRunning(profile)) throw new Error('켜져 있는 프로필은 이름을 바꿀 수 없습니다. 먼저 정지해 주세요')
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
  writeProfileMeta(dir, { ...readProfileMeta(dir), proxy: proxyToBinding(proxy) })
  return {}
}

async function stop({ profile }) {
  warmAborts.get(profile)?.abort()
  const s = sessions.get(profile)
  if (!s) return {}
  sessions.delete(profile)
  await stopWatch(s)
  await s.result.browser.close()
  return {}
}

function checkName(name) {
  name = String(name ?? '').trim()
  if (!name) throw new Error('이름을 입력해 주세요')
  if (BAD_NAME.test(name)) throw new Error('이름에 \\ / : * ? " < > | 는 쓸 수 없습니다')
  if (profileExists(name)) throw new Error('같은 이름의 프로필이 이미 있습니다')
  return name
}

// Chrome versions this computer can run, newest first. The catalogue is fetched
// at most once a day; offline it is what the SDK and its cache already know.
async function kernels() {
  const cache = defaultCacheDir()
  await refreshKernelVersions(cache)
  const list = kernelsForPlatform().map((k) => ({
    version: k.version,
    android: kernelSupportsAndroid(k.version),
    installed: isKernelInstalled(cache, k),
  }))
  return { kernels: list, default: defaultKernelVersion().version }
}

// A new identity built from the choices, not saved. The form shows it and sends
// it back with 만들기, so the profile gets the very identity that was shown.
//
// A real one (paid plans) is a whole machine from Antibrow's library, a
// different one each time. It is refused rather than made up when the plan has none.
// An Android phone is always a real one.
const wantsReal = (fingerprint) => !!fingerprint?.real || fingerprint?.device === 'android'

async function draft({ fingerprint = {}, key }) {
  const android = fingerprint.device === 'android'
  // no version chosen: the newest one, which only the fetched catalogue knows
  if (!fingerprint.kernel) await refreshKernelVersions(defaultCacheDir())
  const newest = android ? kernelsForPlatform().find((k) => kernelSupportsAndroid(k.version)) : undefined
  const kernel = String(fingerprint.kernel || (newest ?? defaultKernelVersion()).version)
  if (android && !kernelSupportsAndroid(kernel)) throw new Error(`안드로이드는 크롬 ${kernel}에서 쓸 수 없습니다. 더 높은 버전을 골라 주세요`)
  const real = wantsReal(fingerprint)
  if (real && !key) throw new Error('Antibrow API 키를 먼저 넣어 주세요')
  const init = real
    ? { deviceType: android ? 'android' : 'desktop', device: await realDevice(android ? 'android' : 'windows', key) }
    : fingerprint.hardware === 'generated'
      ? {
          deviceType: 'desktop',
          os: 'windows',
          hardware: 'generated',
          // none given: 125% or 150% at random, the SDK's own default
          screenScale: fingerprint.screenScale === 'host' ? 'host' : Number(fingerprint.screenScale) || undefined,
        }
      : // with this computer's hardware the screen is this computer's too
        { deviceType: 'desktop', os: 'windows', hardware: 'host' }
  const persona = generatePersona(Number(kernel), kernel, init)
  return { persona, identity: identity(persona, real) }
}

async function realDevice(os, key) {
  try {
    return await fetchRealDevice({ os, key })
  } catch (e) {
    const why = /40[13]|paid|plan|upgrade|subscri/i.test(e.message) ? '유료 요금제에서만 쓸 수 있습니다' : e.message
    throw new Error(`실제 기기 지문을 받지 못했습니다: ${why}`)
  }
}

// Saves what the form sets. A field left undefined keeps what the profile has.
// Everything is checked before anything is written.
function applySettings(dir, form) {
  const meta = readProfileMeta(dir) ?? {}
  if (form.group !== undefined) meta.group = String(form.group).trim() || undefined
  if (form.tags !== undefined) {
    const tags = [...new Set((form.tags ?? []).map((t) => String(t).trim()).filter(Boolean))]
    meta.tags = tags.length ? tags : undefined
  }
  if (form.proxy !== undefined) {
    meta.proxy = proxyToBinding(form.proxy)
  }

  const settings = readSettings(dir)
  if (form.note !== undefined) settings.note = String(form.note).trim()
  if (form.canvasNoise !== undefined) settings.canvasNoise = !!form.canvasNoise
  if (form.followExitLanguage !== undefined) settings.followExitLanguage = !!form.followExitLanguage
  writeProfileMeta(dir, meta)
  writeSettings(dir, settings)
}

async function create({ profile, persona, fingerprint, key, ...form }) {
  const name = checkName(profile)
  const identityOf = persona ?? (await draft({ fingerprint, key })).persona
  const dir = getProfileDir(name)
  try {
    // the folder and its fingerprint are made now, not at the first start
    writePersona(dir, identityOf)
    loadOrGeneratePersona(dir)
    if (wantsReal(fingerprint)) writeSettings(dir, { real: true })
    applySettings(dir, form)
  } catch (e) {
    rmSync(dir, { recursive: true, force: true })
    throw e
  }
  return {}
}

// Everything the edit form shows. The proxy goes back to 병무청 whole and leaves
// it as host:port only.
function info({ profile }) {
  const entry = entryOf(profile)
  if (!entry) throw new Error('프로필이 없습니다')
  const meta = readProfileMeta(entry.dir) ?? {}
  const settings = readSettings(entry.dir)
  return {
    name: profile,
    running: sessions.has(profile),
    group: meta.group ?? '',
    tags: meta.tags ?? [],
    note: settings.note ?? '',
    proxy: proxyOf(entry),
    canvasNoise: settings.canvasNoise !== false,
    followExitLanguage: !!settings.followExitLanguage,
    identity: identity(readPersona(entry.dir), settings.real),
  }
}

async function update({ profile, name, kernel, key, ...form }) {
  const entry = entryOf(profile)
  if (!entry) throw new Error('프로필이 없습니다')
  const running = sessions.has(profile)
  const current = readPersona(entry.dir)
  const moveKernel = kernel && current && String(current.kernelVersion) !== String(kernel)
  if (running && moveKernel) throw new Error('켜져 있는 프로필은 크롬 버전을 바꿀 수 없습니다. 먼저 정지해 주세요')
  if (moveKernel && current.deviceType === 'android' && !kernelSupportsAndroid(String(kernel))) {
    throw new Error(`안드로이드 프로필은 크롬 ${kernel}에서 쓸 수 없습니다`)
  }
  const renaming = name !== undefined && String(name).trim() !== profile
  if (renaming) {
    if (running) throw new Error('켜져 있는 프로필은 이름을 바꿀 수 없습니다. 먼저 정지해 주세요')
    checkName(name)
  }
  applySettings(entry.dir, form)
  if (moveKernel) await setProfileKernelVersion({ profileDir: entry.dir, version: String(kernel) })
  if (renaming) await rename({ profile, name, key })
  return {}
}

// Goes through the proxy itself: ok means a request really came back through it.
async function probe(url) {
  const r = await probeProxyExit(url, 12000)
  return {
    ok: !!r.ok,
    latencyMs: Math.round(r.latencyMs ?? 0),
    ip: r.geo?.ip ?? '',
    countryCode: r.geo?.countryCode ?? '',
    country: r.geo?.country ?? '',
    city: r.geo?.city ?? '',
    timezone: r.geo?.timezone ?? '',
    error: r.ok ? '' : r.error || '응답이 없습니다',
  }
}

async function checkProxy({ proxy, key }) {
  if (!proxy) throw new Error('프록시 주소가 없습니다')
  const id = managedId(proxy)
  return id ? withTicket({ key, id }, probe) : probe(proxy)
}

// Checks the profile's proxy and remembers the answer for the list.
async function checkProfile({ profile, key }) {
  const entry = entryOf(profile)
  if (!entry) throw new Error('프로필이 없습니다')
  const proxy = proxyOf(entry)
  if (!proxy) throw new Error('프록시가 없는 프로필입니다')
  const result = { ...(await checkProxy({ proxy, key })), host: hostOf(proxy) }
  const settings = readSettings(entry.dir)
  settings.geo = { ...result, at: Math.floor(Date.now() / 1000) }
  writeSettings(entry.dir, settings)
  return result
}

// A new profile with the same settings and kind of identity, but its own
// fingerprint and empty browser data: two profiles with one fingerprint would
// be linked by any site that sees both.
async function duplicate({ profile, name, key }) {
  const entry = entryOf(profile)
  if (!entry) throw new Error('프로필이 없습니다')
  const from = info({ profile })
  const p = readPersona(entry.dir)
  const fingerprint = {
    real: from.identity?.real,
    kernel: p?.kernelVersion,
    device: p?.deviceType ?? 'desktop',
    hardware: p?.hardware === 'host' ? 'host' : 'generated',
    screenScale: p?.hostScreen ? 'host' : [100, 125, 150].find((s) => s === Math.round((p?.devicePixelRatio ?? 0) * 100)),
  }
  await create({
    profile: name,
    key,
    fingerprint,
    group: from.group,
    tags: from.tags,
    note: from.note,
    proxy: from.proxy,
    canvasNoise: from.canvasNoise,
    followExitLanguage: from.followExitLanguage,
  })
  return {}
}

// One .fpprofile file: fingerprint, cookies, logins, bookmarks, passkeys, plus
// 병무청's settings for the profile.
async function exportProfile({ profile, path, key }) {
  if (isRunning(profile)) throw new Error('켜져 있는 프로필은 내보낼 수 없습니다. 먼저 정지해 주세요')
  const entry = entryOf(profile)
  if (!entry) throw new Error('프로필이 없습니다')
  const from = info({ profile })
  const p = readPersona(entry.dir)
  // Antibrow's own proxy belongs to this account, so it is not put in the file.
  // An encrypted profile is opened on a copy first, which needs the key.
  const buf = await exportProfileArchiveAsync(entry.dir, {
    name: profile,
    kernelVersion: p?.kernelVersion,
    proxyUrl: managedId(from.proxy) ? undefined : from.proxy || undefined,
    realFingerprint: from.identity?.real || undefined,
    canvasNoise: from.canvasNoise,
    deviceType: p?.deviceType ?? 'desktop',
    extra: {
      mma: {
        group: from.group,
        tags: from.tags,
        note: from.note,
        followExitLanguage: from.followExitLanguage,
      },
    },
  }, { key, cacheDir: defaultCacheDir() })
  writeFileSync(path, buf)
  return {}
}

// Imported under the file's name; a name already taken gets " (2)", " (3)", ...
function importProfile({ path }) {
  const buf = readFileSync(path)
  const base = basename(path, extname(path)).trim().replace(BAD_NAME, '_') || '가져온 프로필'
  let name = base
  for (let n = 2; profileExists(name); n++) name = `${base} (${n})`
  const dir = getProfileDir(name)
  try {
    const meta = importProfileArchive(buf, dir)
    const extra = meta.extra?.mma ?? meta.extra?.gnar ?? {}
    if (meta.realFingerprint) writeSettings(dir, { real: true })
    applySettings(dir, {
      group: extra.group,
      tags: extra.tags,
      note: extra.note,
      proxy: meta.proxyUrl || undefined,
      canvasNoise: meta.canvasNoise,
      followExitLanguage: extra.followExitLanguage,
    })
  } catch (e) {
    rmSync(dir, { recursive: true, force: true })
    throw new Error(`가져올 수 없는 파일입니다: ${e.message}`)
  }
  return { name }
}

async function remove({ profile, key }) {
  if (isRunning(profile)) throw new Error('켜져 있는 프로필은 삭제할 수 없습니다. 먼저 정지해 주세요')
  const entry = entryOf(profile)
  if (!entry) throw new Error('프로필이 없습니다')
  if (entry.origin === 'server') {
    if (!key) throw new Error('클라우드 프로필을 지우려면 API 키가 필요합니다')
    await deleteProfile({ key, id: entry.id })
  }
  rmSync(entry.dir, { recursive: true, force: true })
  return {}
}

// Live view inside 병무청: the browser's own screencast over the SDK's CDP connection.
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
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: 760, maxHeight: 800, everyNthFrame: 2 })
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

// 병무청 is closing: close every browser it started, so none is left open behind it.
async function stopAll() {
  await Promise.all([...sessions.keys()].map((profile) => stop({ profile }).catch(() => {})))
  return {}
}

async function warm(params) {
  const profile = params?.profile
  warmAborts.get(profile)?.abort()
  const ac = new AbortController()
  if (profile) warmAborts.set(profile, ac)
  try {
    return await runWarm(params, {
      sessions,
      start,
      stop,
      signal: ac.signal,
      note: (message, fail) => send({ event: 'note', profile, message: String(message || ''), fail: !!fail }),
    })
  } finally {
    if (profile && warmAborts.get(profile) === ac) warmAborts.delete(profile)
  }
}

function warmKeywords() {
  return { keywords: RANDOM_KEYWORDS }
}

const methods = {
  stopAll,
  ping: () => ({ ok: true }),
  list,
  start,
  stop,
  warm,
  warmKeywords,
  create,
  delete: remove,
  rename,
  pause,
  resume,
  setProxy,
  watch,
  unwatch,
  kernels,
  draft,
  info,
  update,
  checkProxy,
  checkProfile,
  duplicate,
  export: exportProfile,
  import: importProfile,
  account,
  managedProxies,
  claimProxy,
  swapProxy: (p) => swapProxy(p, isRunning),
  releaseProxy,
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
