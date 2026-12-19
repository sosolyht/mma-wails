// 워밍 중 네트워크 진단: 실패 분류, 트래픽 집계(proxy/direct/cache), 페이지 내 요청 실패 로그.
import { isTrackerUrl } from './warm-routes.js'

export function isNetFail(e) {
  const m = String(e?.message || e || '')
  return /ERR_TIMED_OUT|ETIMEDOUT|ECONNRESET|Timeout \d+ms|chrome-error|ERR_PROXY|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_TUNNEL|ERR_EMPTY|interrupted by another navigation|net::ERR_/i.test(m)
}

export function siteOf(url) {
  try {
    return new URL(url).host
  } catch {
    return String(url || '').slice(0, 48)
  }
}

export function netCode(e) {
  const m = String(e?.message || e || '')
  const hit =
    m.match(/net::[A-Z0-9_]+/) ||
    m.match(/\bERR_[A-Z0-9_]+\b/) ||
    m.match(/\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EPIPE|EHOSTUNREACH)\b/) ||
    m.match(/Timeout \d+ms/)
  if (hit) return hit[0]
  if (/chrome-error/i.test(m)) return 'chrome-error'
  if (/interrupted by another navigation/i.test(m)) return 'nav-interrupted'
  if (/ERR_ABORTED|net::ERR_ABORTED/i.test(m)) return 'ERR_ABORTED'
  return 'timeout'
}

export function proxyHost(proxy) {
  if (!proxy) return '(없음)'
  try {
    if (proxy.startsWith('managed://')) return proxy
    return new URL(proxy).host
  } catch {
    return String(proxy).split('@').pop() || proxy
  }
}

// proxy = 프록시로 나간 것만. route.fulfill(캐시/직행)은 CDP에도 잡혀서 localUrl로 제외.
// top 은 proxy만. direct/cache는 각각 별도.
export async function attachTrafficMeter(page) {
  const byType = Object.create(null)
  const proxyByUrl = new Map()
  const meta = new Map() // requestId → { url, type }
  const localUrls = new Set() // fulfill로 준 URL (origin+path) — CDP proxy 집계에서 제외
  let proxyBytes = 0
  let client
  const norm = (raw) => {
    try {
      const u = new URL(raw)
      return u.origin + u.pathname
    } catch {
      return String(raw || '')
    }
  }
  const UNKNOWN = { url: '(unknown)', type: 'other' }
  const bumpProxy = (url, type, n) => {
    if (!n || n < 0) return
    proxyBytes += n
    const t = String(type || 'other').toLowerCase()
    byType[t] = (byType[t] || 0) + n
    const key = url || '(unknown)'
    const prev = proxyByUrl.get(key) || { url: key, bytes: 0, type: t }
    prev.bytes += n
    prev.type = t
    proxyByUrl.set(key, prev)
  }
  const add = (id, n) => {
    if (!n || n < 0) return
    const m = meta.get(id) || UNKNOWN
    meta.delete(id)
    if (localUrls.has(m.url)) return
    bumpProxy(m.url, m.type, n)
  }
  try {
    client = await page.context().newCDPSession(page)
    await client.send('Network.enable')
    client.on('Network.requestWillBeSent', (e) => {
      const raw = e.request?.url || ''
      const type = String(e.type || e.resourceType || 'Other').toLowerCase()
      meta.set(e.requestId, { url: norm(raw), type })
    })
    client.on('Network.responseReceived', (e) => {
      const cur = meta.get(e.requestId) || UNKNOWN
      const raw = e.response?.url || cur.url
      const type = String(e.type || cur.type || 'Other').toLowerCase()
      meta.set(e.requestId, { url: norm(raw), type })
    })
    client.on('Network.loadingFinished', (e) => add(e.requestId, e.encodedDataLength || 0))
    client.on('Network.loadingFailed', (e) => meta.delete(e.requestId))
  } catch { /* CDP 불가 시 집계 생략 */ }
  let cacheBytes = 0
  let cacheHits = 0
  let directBytes = 0
  return {
    /** 캐시/직행/proxy-fetch 후 fulfill 하는 URL — CDP가 proxy로 세지 않게 */
    markLocal(url) {
      const u = norm(url)
      if (u) localUrls.add(u)
    },
    addCache(n) {
      const bytes = Number(n) || 0
      if (bytes <= 0) return
      cacheBytes += bytes
      cacheHits++
    },
    addDirect(n) {
      const bytes = Number(n) || 0
      if (bytes <= 0) return
      directBytes += bytes
    },
    addProxy(url, type, n) {
      bumpProxy(norm(url), type, Number(n) || 0)
    },
    snapshot() {
      const top = [...proxyByUrl.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 20)
      return { proxyBytes, cacheBytes, cacheHits, directBytes, byType: { ...byType }, top }
    },
    async detach() {
      try { await client?.detach() } catch { /* */ }
    },
  }
}

export function fmtMB(n) {
  return `${(Number(n || 0) / (1024 * 1024)).toFixed(2)} MB`
}

function shortUrl(url) {
  try {
    const u = new URL(url)
    const s = u.origin + u.pathname
    return s.length > 120 ? s.slice(0, 117) + '…' : s
  } catch {
    return String(url || '').slice(0, 120)
  }
}

// 페이지 안 XHR/스크립트 실패를 활동 로그에 (의도적 abort·이미지 차단은 제외, 앞쪽만).
export function installNetErrorLog(page, note, { allowImages }) {
  let n = 0
  const say = (msg) => {
    n++
    if (n <= 15 || n % 25 === 0) note?.(`네트워크 · ${msg}`, false)
  }
  const skipType = (t) => !allowImages && (t === 'image' || t === 'media' || t === 'font' || t === 'stylesheet')
  page.on('requestfailed', (req) => {
    try {
      const t = req.resourceType()
      if (skipType(t)) return
      const url = req.url()
      if (isTrackerUrl(url)) return
      const err = req.failure()?.errorText || 'failed'
      if (/ERR_ABORTED/i.test(err)) return
      say(`${t} ${err} · ${shortUrl(url)}`)
    } catch { /* */ }
  })
  page.on('response', (res) => {
    try {
      const status = res.status()
      if (status < 400) return
      const req = res.request()
      const t = req.resourceType()
      if (skipType(t)) return
      const url = res.url()
      if (isTrackerUrl(url)) return
      say(`${t} HTTP ${status} · ${shortUrl(url)}`)
    } catch { /* */ }
  })
}
