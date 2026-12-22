// 병무청 ↔ Antidetect 앱. One JSON request per stdin line, one reply per stdout line.
// Lines with an "event" field (live view frames) are sent on their own.
import { createInterface } from 'node:readline'
import {
  createProfile,
  deleteProfile,
  findProfile,
  listProfiles,
  lastBalance,
  needProfile,
  patchProfile,
  overridesFor,
  proxyBody,
  forgetProfiles,
  startSession,
  stopSession,
} from './antidetect.js'
import { dropSettings, proxyOf, readSettings, renameSettings, writeSettings } from './files.js'
import { canProbe, probeProxyExit } from './proxy-probe.js'
import { warm as runWarm } from './warm.js'
import { randomKeywords } from './keywords.js'
import { arrangeHeadedWindows } from './window-tile.js'

/** @type {Map<string, {result: any, startTime: number, proxy: string, paused: boolean, headed?: boolean, pausers?: any[], watch?: any}>} */
const sessions = new Map()
/** @type {Map<string, AbortController>} */
const warmAborts = new Map()
/** @type {ReturnType<typeof setTimeout> | null} */
let arrangeTimer = null
let lastKey = '' // list 처럼 키 없이 불리는 호출용

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
const keyOf = (key) => (key ? (lastKey = key) : lastKey)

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

// 지문은 Antidetect 서버가 발급해 앱이 갖고 있어서, 화면에는 병무청이 정한 종류만 보인다.
function identity(settings) {
  const android = settings.device === 'android'
  return {
    kernel: '',
    device: android ? 'android' : 'desktop',
    os: android ? 'android' : 'windows',
    hardware: 'generated',
    hostScreen: false,
    screen: '',
    dpr: 0,
    gpu: '',
    cores: 0,
    memory: 0,
    ua: '',
    languages: ['ko-KR', 'ko'],
    model: settings.deviceModel ?? '',
    androidVersion: 0,
    real: false,
  }
}

async function list(params = {}) {
  const key = keyOf(params.key)
  const found = await listProfiles(key)
  const names = new Set(found.map((p) => p.name))
  const profiles = found.map((p) => {
    const s = sessions.get(p.name)
    const settings = readSettings(p.name)
    const next = settings.proxy ?? ''
    const proxy = s ? s.proxy : next
    // a check of another proxy says nothing about this one
    const geo = settings.geo && settings.geo.host === hostOf(proxy) ? settings.geo : undefined
    return {
      name: p.name,
      running: !!s,
      paused: !!s?.paused,
      startTime: s?.startTime ?? 0,
      proxy,
      nextProxy: next,
      group: p.group ?? '',
      tags: p.tags ?? [],
      note: settings.note ?? '',
      kernel: '',
      device: settings.device === 'android' ? 'android' : 'desktop',
      check: geo ? { ok: geo.ok, ip: geo.ip ?? '', countryCode: geo.countryCode ?? '', country: geo.country ?? '', city: geo.city ?? '', latencyMs: geo.latencyMs ?? 0, at: geo.at ?? 0, error: geo.error ?? '' } : null,
    }
  })
  // 목록에 없는데 켜져 있는 프로필(앱에서 막 지운 것 등)은 켜진 채로 보인다
  for (const [name, s] of sessions) {
    if (names.has(name)) continue
    profiles.push({ name, running: true, paused: !!s.paused, startTime: s.startTime, proxy: s.proxy, nextProxy: s.proxy, group: '', tags: [], note: '', kernel: '', device: 'desktop', check: null })
  }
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
  key = keyOf(key)
  if (sessions.has(profile)) return {}
  const found = await needProfile(key, profile)
  const settings = readSettings(profile)
  const proxy = settings.proxy ?? ''
  // 프록시를 바꾼 뒤 처음 켜는 때에만 앱에 알린다 (호출마다 포인트가 든다)
  if ((settings.appliedProxy ?? '') !== proxy) {
    await patchProfile(key, found.id, { proxy: proxyBody(proxy) })
    writeSettings(profile, { ...settings, appliedProxy: proxy })
  }
  const headed = !headless
  const result = await startSession(key, { profileId: found.id, headless: !!headless })
  // 클라우드 동기화는 쓰지 않으므로 그 안내는 보여 주지 않는다
  for (const w of result.warnings.filter((w) => !/동기화/.test(String(w)))) send({ event: 'note', profile, message: String(w), fail: false })
  const s = {
    result,
    startTime: Math.floor(Date.now() / 1000),
    proxy,
    paused: false,
    headed,
  }
  sessions.set(profile, s)
  const gone = () => {
    if (sessions.get(profile) === s) sessions.delete(profile)
    if (headed) scheduleArrangeWindows()
  }
  result.browser.on('disconnected', gone)
  result.context.on('close', gone)
  if (headed) scheduleArrangeWindows()
  // the proxy is tried now, without holding up the start, so a dead one is said
  if (proxy && canProbe(proxy)) {
    checkProfile({ profile, key })
      .catch((e) => ({ ok: false, host: hostOf(proxy), error: String(e?.message ?? e) }))
      .then((check) => send({ event: 'check', profile, check }))
  }
  return {}
}

const BAD_NAME = /[\\/:*?"<>|\x00-\x1f]/

function validName(name) {
  name = String(name ?? '').trim()
  if (!name) throw new Error('이름을 입력해 주세요')
  if (BAD_NAME.test(name)) throw new Error('이름에 \\ / : * ? " < > | 는 쓸 수 없습니다')
  return name
}

async function rename({ profile, name, key }) {
  name = validName(name)
  key = keyOf(key)
  if (name === profile) return {}
  if (isRunning(profile)) throw new Error('켜져 있는 프로필은 이름을 바꿀 수 없습니다. 먼저 정지해 주세요')
  if (await findProfile(key, name, { fresh: true })) throw new Error('같은 이름의 프로필이 이미 있습니다')
  const found = await needProfile(key, profile)
  await patchProfile(key, found.id, { name })
  renameSettings(profile, name)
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

// 다음 시작부터 쓴다: 앱에는 그때 알린다.
function setProxy({ profile, proxy }) {
  writeSettings(profile, { ...readSettings(profile), proxy: proxy || '' })
  return {}
}

async function stop({ profile, key }) {
  warmAborts.get(profile)?.abort()
  const s = sessions.get(profile)
  if (!s) return {}
  sessions.delete(profile)
  await stopWatch(s)
  await s.result.browser.close().catch(() => {}) // 연결만 끊긴다: 브라우저는 앱이 닫는다
  await stopSession(keyOf(key), s.result.sessionId)
  return {}
}

async function checkName(name, key) {
  name = validName(name)
  if (await findProfile(key, name, { fresh: true })) throw new Error('같은 이름의 프로필이 이미 있습니다')
  return name
}

// Chrome 버전은 Antidetect 앱이 정한다.
function kernels() {
  return { kernels: [], default: '' }
}

// 지문은 서버가 프로필을 만들 때 발급한다. 만들기 전에 보여 줄 수 있는 것은 종류뿐이다.
function draft({ fingerprint = {} }) {
  const settings = { device: fingerprint.device === 'android' ? 'android' : 'desktop' }
  return { persona: {}, identity: identity(settings) }
}

async function create({ profile, fingerprint, key, persona, ...form }) {
  key = keyOf(key)
  const name = await checkName(profile, key)
  const device = fingerprint?.device === 'android' ? 'android' : 'desktop'
  const proxy = form.proxy || ''
  const made = await createProfile(key, {
    name,
    device,
    group: String(form.group ?? '').trim(),
    tags: [...new Set((form.tags ?? []).map((t) => String(t).trim()).filter(Boolean))],
    proxy,
    canvasNoise: form.canvasNoise,
  })
  writeSettings(name, {
    device,
    deviceModel: made.deviceModel,
    note: String(form.note ?? '').trim(),
    proxy,
    appliedProxy: proxy,
    canvasNoise: form.canvasNoise !== false,
    followExitLanguage: !!form.followExitLanguage,
  })
  return {}
}

// Everything the edit form shows. The proxy goes back to 병무청 whole and leaves
// it as host:port only.
async function info({ profile, key }) {
  const found = await needProfile(keyOf(key), profile)
  const settings = readSettings(profile)
  return {
    name: profile,
    running: sessions.has(profile),
    group: found.group ?? '',
    tags: found.tags ?? [],
    note: settings.note ?? '',
    proxy: proxyOf(profile),
    canvasNoise: settings.canvasNoise !== false,
    followExitLanguage: !!settings.followExitLanguage,
    identity: identity(settings),
  }
}

async function update({ profile, name, kernel, key, ...form }) {
  key = keyOf(key)
  const found = await needProfile(key, profile)
  const settings = readSettings(profile)
  const renaming = name !== undefined && String(name).trim() !== profile
  if (renaming && isRunning(profile)) throw new Error('켜져 있는 프로필은 이름을 바꿀 수 없습니다. 먼저 정지해 주세요')
  if (renaming) await checkName(name, key)

  const body = {}
  if (form.group !== undefined) body.group = String(form.group).trim()
  if (form.tags !== undefined) body.tags = [...new Set((form.tags ?? []).map((t) => String(t).trim()).filter(Boolean))]
  if (form.canvasNoise !== undefined && !!form.canvasNoise !== (settings.canvasNoise !== false)) {
    body.fingerprintOverrides = overridesFor({
      device: settings.device,
      deviceModel: settings.deviceModel,
      proxy: form.proxy !== undefined ? form.proxy : settings.proxy,
      canvasNoise: !!form.canvasNoise,
    })
  }
  if (Object.keys(body).length) await patchProfile(key, found.id, body)

  if (form.note !== undefined) settings.note = String(form.note).trim()
  if (form.proxy !== undefined) settings.proxy = form.proxy || ''
  if (form.canvasNoise !== undefined) settings.canvasNoise = !!form.canvasNoise
  if (form.followExitLanguage !== undefined) settings.followExitLanguage = !!form.followExitLanguage
  writeSettings(profile, settings)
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

async function checkProxy({ proxy }) {
  if (!proxy) throw new Error('프록시 주소가 없습니다')
  return probe(proxy)
}

// Checks the profile's proxy and remembers the answer for the list.
async function checkProfile({ profile }) {
  const proxy = proxyOf(profile)
  if (!proxy) throw new Error('프록시가 없는 프로필입니다')
  const result = { ...(await probe(proxy)), host: hostOf(proxy) }
  const settings = readSettings(profile)
  settings.geo = { ...result, at: Math.floor(Date.now() / 1000) }
  writeSettings(profile, settings)
  return result
}

// A new profile with the same settings, but its own fingerprint and empty browser data:
// two profiles with one fingerprint would be linked by any site that sees both.
async function duplicate({ profile, name, key }) {
  const from = await info({ profile, key })
  const settings = readSettings(profile)
  await create({
    profile: name,
    key,
    fingerprint: { device: settings.device },
    group: from.group,
    tags: from.tags,
    note: from.note,
    proxy: from.proxy,
    canvasNoise: from.canvasNoise,
    followExitLanguage: from.followExitLanguage,
  })
  return {}
}

function unsupported(what) {
  return () => {
    throw new Error(`${what}은(는) Antidetect에서 지원하지 않습니다`)
  }
}

async function remove({ profile, key }) {
  key = keyOf(key)
  if (isRunning(profile)) throw new Error('켜져 있는 프로필은 삭제할 수 없습니다. 먼저 정지해 주세요')
  const found = await needProfile(key, profile)
  await deleteProfile(key, found.id)
  dropSettings(profile)
  return {}
}

// 키가 맞는지, 앱이 켜져 있는지, 포인트가 얼마인지. 목록 호출 하나로 본다 (목록은 잠깐 기억해 둔다).
async function account({ key }) {
  await listProfiles(keyOf(key))
  return { plan: '', expiresAt: '', concurrency: 0, balance: lastBalance() }
}

// Live view inside 병무청: the browser's own screencast over the CDP connection.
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
  forgetProfiles()
  return {}
}

async function warm(params) {
  const profile = params?.profile
  keyOf(params?.key)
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
  return { keywords: randomKeywords() }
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
  export: unsupported('프로필 내보내기'),
  import: unsupported('프로필 가져오기'),
  account,
  managedProxies: () => ({ proxies: [], quota: { limit: 0, used: 0, remaining: 0, held: 0, holdCap: 0 } }),
  claimProxy: unsupported('프록시 받기'),
  swapProxy: unsupported('프록시 교체'),
  releaseProxy: unsupported('프록시 반납'),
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
