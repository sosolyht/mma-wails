// 병무청 ↔ Antidetect 데스크톱 앱의 로컬 API (http://127.0.0.1:9333/api/v1).
// 앱이 브라우저를 띄우고, 병무청은 돌려받은 wsEndpoint 로 Playwright 를 붙인다.
// 호출마다 포인트가 차감되므로 프로필 목록은 한 번 받아 계속 기억한다. 병무청이 바꾼 것은 기억한 목록에
// 반영하고, 찾는 이름이 없을 때만 다시 받는다 (다른 PC·앱에서 바꾼 것은 그때나 병무청을 다시 켜면 보인다).
import { chromium } from 'playwright-core'
import { readSettings, writeSettings } from './files.js'

const ROOT = (process.env.ANTIDETECT_URL || 'http://127.0.0.1:9333').replace(/\/+$/, '')
const API = ROOT + '/api/v1'
const RETRY_MS = 30_000 // 목록 받기가 실패하면 이만큼은 다시 묻지 않는다

// 모바일 프리셋 (문서 7장). 전체 목록은 GET /v1/profile/_mobile-presets
const ANDROID_MODELS = ['galaxy-s24', 'galaxy-s24-plus', 'galaxy-s24-ultra', 'galaxy-s23', 'pixel-9-pro', 'pixel-9', 'pixel-8-pro', 'pixel-8', 'oneplus-12', 'xiaomi-14']

const MESSAGES = {
  UNAUTHENTICATED: 'Antidetect 앱에 로그인되어 있지 않습니다. 앱을 열어 로그인(앱 로그인 키 ADP-…)한 뒤 다시 시도해 주세요',
  MISSING_API_KEY: 'Antidetect API 키를 먼저 넣어 주세요',
  INVALID_KEY: 'Antidetect API 키가 맞지 않거나, 이 PC의 Antidetect 앱이 활성화되어 있지 않습니다',
  AUTH_MISMATCH: 'Antidetect API 키의 주인과 앱 로그인 계정이 다릅니다',
  INSUFFICIENT_POINTS: 'Antidetect 포인트가 부족합니다. 마이페이지에서 충전해 주세요',
  RATE_LIMITED: 'Antidetect 호출이 너무 잦습니다 (분당 100회). 잠시 뒤 다시 시도해 주세요',
  PROFILE_LIMIT_EXCEEDED: 'Antidetect 프로필 한도를 넘었습니다',
  FIREFOX_RUNTIME_MISSING: 'Antidetect의 Firefox 런타임이 아직 없습니다',
  SESSION_NOT_FOUND: '이미 종료된 세션입니다',
  CLOUD_UNREACHABLE: 'Antidetect 서버에 닿지 않습니다. 잠시 뒤 다시 시도해 주세요',
}

function fail(message, code = '') {
  const e = new Error(message)
  e.code = code
  // Go 쪽 index.js 의 오류 변환이 이 이름을 보고 "동시 실행 한도"로 다룬다
  if (code === 'RATE_LIMITED') e.name = 'ConcurrencyLimitError'
  return e
}

export async function call(method, path, { key, body, auth = true, timeout = 90_000 } = {}) {
  if (auth && !key) throw fail(MESSAGES.MISSING_API_KEY, 'MISSING_API_KEY')
  const headers = { 'Content-Type': 'application/json' }
  if (auth) headers['X-API-Key'] = key
  let res
  try {
    res = await fetch(API + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    })
  } catch (e) {
    if (e?.name === 'TimeoutError') throw fail('Antidetect 앱이 응답하지 않습니다')
    throw fail('Antidetect 앱이 꺼져 있습니다. 앱을 켜고 로그인한 뒤 다시 시도해 주세요', 'APP_DOWN')
  }
  const text = await res.text()
  let data = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    // 본문이 JSON 이 아니면 아래 오류 메시지에 그대로 쓴다
  }
  if (!res.ok) {
    const code = data.code || data.error?.code || ''
    const raw = typeof data.error === 'string' ? data.error : data.error?.message || data.message || ''
    throw fail(MESSAGES[code] || `Antidetect: ${raw || `서버 오류 (HTTP ${res.status}). 잠시 뒤 다시 시도해 주세요`}`, code)
  }
  if (typeof data.balance === 'number') balance = data.balance
  return data
}

// ---- 프로필 목록 ----

let balance = null // 마지막 응답에 실려 온 포인트

/** 마지막으로 본 포인트. 아직 모르면 null */
export const lastBalance = () => balance

let cache = { at: 0, key: '', profiles: [] }

let failed = null // 마지막으로 실패한 목록 받기
let pending = null // 받고 있는 목록. 동시에 찾는 쪽은 같이 기다린다
let version = 0 // 목록이 바뀔 때마다 오른다: 바뀌기 전에 보낸 요청의 답은 기억하지 않는다

export function forgetProfiles() {
  version++
  failed = null
  cache = { at: 0, key: '', profiles: [] }
}

// 방금 성공한 변경을 기억한 목록에 반영한다
function editProfiles(change) {
  version++
  if (cache.at) cache = { ...cache, profiles: change(cache.profiles) }
}

/** 이 이름·키로 마지막에 받은 목록. 호출하지 않는다. */
export const cachedProfiles = () => cache.profiles

export async function listProfiles(key, { fresh = false } = {}) {
  if (!fresh && cache.at && cache.key === key) return cache.profiles
  // 화면이 몇 초마다 묻는 동안 실패한 호출을 되풀이하지 않는다
  if (!fresh && failed?.key === key && Date.now() - failed.at < RETRY_MS) throw failed.error
  if (pending?.key === key && pending.version === version) return pending.promise
  const mine = { key, version }
  mine.promise = call('GET', '/profile/list', { key })
    .then((out) => {
      const profiles = Array.isArray(out.profiles) ? out.profiles : []
      if (version === mine.version) cache = { at: Date.now(), key, profiles }
      failed = null
      return profiles
    })
    .catch((error) => {
      failed = { at: Date.now(), key, error }
      throw error
    })
    .finally(() => {
      if (pending === mine) pending = null
    })
  pending = mine
  return mine.promise
}

export async function findProfile(key, name, { fresh = false } = {}) {
  let found = (await listProfiles(key, { fresh })).find((p) => p.name === name)
  // 목록이 낡았을 수 있으니 못 찾으면 한 번만 새로 받는다
  if (!found && !fresh) found = (await listProfiles(key, { fresh: true })).find((p) => p.name === name)
  return found
}

export async function needProfile(key, name) {
  const p = await findProfile(key, name)
  if (!p) throw new Error('프로필이 없습니다')
  return p
}

// ---- 프록시 ----

/** 프록시 URL → 문서 7장의 proxy 객체. 없으면 프록시 없음. */
export function proxyBody(proxyUrl) {
  if (!proxyUrl) return { mode: 'none' }
  const u = new URL(proxyUrl)
  const scheme = u.protocol.replace(':', '')
  if (!['http', 'https', 'socks5'].includes(scheme)) throw new Error(`지원하지 않는 프록시 종류입니다: ${scheme}`)
  const body = { mode: 'custom', scheme, host: u.hostname, port: Number(u.port) || (scheme === 'https' ? 443 : 80) }
  if (u.username) body.username = decodeURIComponent(u.username)
  if (u.password) body.password = decodeURIComponent(u.password)
  return body
}

// ---- 프로필 만들기·바꾸기 ----

/** 모바일 프리셋 하나 (프로필을 만들 때 한 번 골라 설정에 적어 둔다) */
export const randomAndroidModel = () => ANDROID_MODELS[Math.floor(Math.random() * ANDROID_MODELS.length)]

/** 지문 쪽 설정. 지문 자체는 서버가 발급하므로 겹쳐 쓸 것만 보낸다. */
export function overridesFor({ device, deviceModel, proxy, canvasNoise }) {
  const o = { acceptLanguage: 'ko-KR,ko', webrtcMode: 'replace' }
  if (device === 'android') {
    o.os = 'android'
    o.deviceModel = deviceModel || randomAndroidModel()
  } else {
    o.os = 'windows'
  }
  // 프록시가 있으면 시간대는 IP 로 자동 매핑되게 비워 둔다
  if (!proxy) o.timezone = 'Asia/Seoul'
  if (canvasNoise === false) o.canvasMode = 'real'
  return o
}

// 프로필을 만들고 바꾸고 지우는 호출은 하나씩 보낸다: 동시에 만들면 Antidetect 가 502 를 낸다.
// 시작과 정지는 동시에 해도 된다.
let writes = Promise.resolve()
function inTurn(run) {
  const done = writes.then(run)
  writes = done.catch(() => {})
  return done
}

/** @returns {Promise<{ id: string, deviceModel: string }>} */
export const createProfile = (key, spec) => inTurn(() => makeProfile(key, spec))
export const patchProfile = (key, id, body) => inTurn(() => sendPatch(key, id, body))
export const deleteProfile = (key, id) => inTurn(() => sendDelete(key, id))

async function makeProfile(key, { name, device, group, tags, proxy, canvasNoise }) {
  const made = await call('POST', '/profile/create', {
    key,
    body: { name, engine: 'chromium', ...(group ? { group } : {}), ...(tags?.length ? { tags } : {}) },
  })
  const id = made.profile?.id
  if (!id) throw new Error('Antidetect가 프로필 ID를 돌려주지 않았습니다')
  const overrides = overridesFor({ device, proxy, canvasNoise })
  try {
    await call('PATCH', `/profile/${id}`, { key, body: { fingerprintOverrides: overrides, proxy: proxyBody(proxy), ...(group ? { group } : {}), ...(tags?.length ? { tags } : {}) } })
  } catch (e) {
    await call('DELETE', `/profile/${id}`, { key }).catch(() => {})
    forgetProfiles()
    throw e
  }
  editProfiles((list) => [...list.filter((p) => p.id !== id), { id, name, group: group || undefined, tags: tags ?? [] }])
  return { id, deviceModel: overrides.deviceModel ?? '' }
}

/**
 * 같은 이름·그룹·프록시로 새 프로필을 만든다: 지문과 쿠키가 모두 새로 시작된다.
 * 쿠키 쌓기를 마친 프로필을 다음 사이클을 위해 비울 때 쓴다.
 */
export async function recreateProfile(key, name) {
  const old = await needProfile(key, name)
  const s = readSettings(name)
  await deleteProfile(key, old.id)
  const spec = { name, device: s.device, group: old.group, tags: old.tags, proxy: s.proxy, canvasNoise: s.canvasNoise }
  let made
  try {
    made = await createProfile(key, spec)
  } catch {
    made = await createProfile(key, spec) // 한 번 더: 지운 뒤라 프로필이 사라지면 곤란하다
  }
  writeSettings(name, { ...s, deviceModel: made.deviceModel, appliedProxy: s.proxy ?? '' })
  return made.id
}

async function sendPatch(key, id, body) {
  let out
  try {
    out = await call('PATCH', `/profile/${id}`, { key, body })
  } catch (e) {
    forgetProfiles() // 어디까지 바뀌었는지 모른다
    throw e
  }
  const changed = Object.fromEntries(['name', 'group', 'tags'].filter((k) => body[k] !== undefined).map((k) => [k, body[k]]))
  editProfiles((list) => list.map((p) => (p.id === id ? { ...p, ...changed } : p)))
  return out
}

async function sendDelete(key, id) {
  try {
    await call('DELETE', `/profile/${id}`, { key })
  } catch (e) {
    if (e.code !== 'NOT_FOUND') {
      forgetProfiles()
      throw e
    }
    // 이미 없으면 지운 것과 같다
  }
  editProfiles((list) => list.filter((p) => p.id !== id))
}

// ---- 세션 ----

// 브라우저 프로세스의 PID. 창을 앞으로 가져와 실제 마우스를 누를 때 쓴다.
async function browserPid(browser) {
  try {
    const cdp = await browser.newBrowserCDPSession()
    try {
      const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
      return processInfo?.find((p) => p.type === 'browser')?.id ?? 0
    } finally {
      await cdp.detach().catch(() => {})
    }
  } catch {
    return 0
  }
}

/**
 * 저장 프로필을 앱이 띄우게 하고 Playwright 를 붙인다.
 * @returns {{ sessionId: string, browser: import('playwright-core').Browser, context: import('playwright-core').BrowserContext, page: import('playwright-core').Page, pid: number }}
 */
export async function startSession(key, { profileId, headless }) {
  const d = await call('POST', '/browser/start', {
    key,
    body: { profileId, headless: !!headless, cloudSync: { download: false, upload: false } },
    timeout: 5 * 60_000,
  }).catch((e) => {
    if (e.code === 'NOT_FOUND') forgetProfiles() // 다른 곳에서 지웠다: 다음 목록은 새로 받는다
    throw e
  })
  const sessionId = d.sessionId
  if (d.engine === 'firefox') {
    await stopSession(key, sessionId).catch(() => {})
    throw new Error('Firefox 프로필은 쓸 수 없습니다. Chromium 프로필을 만들어 주세요')
  }
  // 문서가 8장에서는 debugAddress, 12장에서는 debuggerAddress 라고 쓴다
  const address = d.debugAddress || d.debuggerAddress
  const endpoint = d.wsEndpoint || (address ? `http://${address}` : '')
  if (!endpoint) {
    await stopSession(key, sessionId).catch(() => {})
    throw new Error('Antidetect가 브라우저 연결 주소를 돌려주지 않았습니다')
  }
  let browser
  try {
    browser = await chromium.connectOverCDP(endpoint)
    const context = browser.contexts()[0]
    if (!context) throw new Error('열린 브라우저 창이 없습니다')
    const page = context.pages()[0] ?? (await context.newPage())
    return { sessionId, browser, context, page, pid: await browserPid(browser), warnings: d.warnings ?? [] }
  } catch (e) {
    forgetProfiles()
    await browser?.close().catch(() => {})
    await stopSession(key, sessionId).catch(() => {})
    throw e
  }
}

export async function stopSession(key, sessionId) {
  try {
    await call('POST', '/browser/stop', { key, body: { sessionId }, timeout: 30_000 })
  } catch (e) {
    if (e.code !== 'SESSION_NOT_FOUND') throw e
  }
}
