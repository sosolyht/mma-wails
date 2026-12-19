// Cookie-bot: wander → hunt gdid → stop → wipe storage → new persona.
import { rmSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  defaultKernelVersion,
  fetchRealDevice,
  generatePersona,
  readPersona,
  writePersona,
} from 'anti-detect-browser'
import { dirOf, entryOf, proxyOf, readSettings, writeSettings } from './files.js'
import {
  between,
  checkAbort,
  createHuman,
  isAdHref,
  isBadPage,
  isJunkHref,
  mulberry32,
  pageLooksBlocked,
  pick,
  shuffle,
  sleep,
} from './humanize.js'
import { randomKeywords } from './keywords.js'
import {
  cacheGetOrLoad,
  cacheStats,
  ensureRemoteAssetCache,
  fetchAssetDirect,
  mustProxyNaver,
  shouldCacheAsset,
} from './asset-cache.js'

const WIPE = new Set([
  'Cookies', 'Cookies-journal', 'Network', 'Local Storage', 'Session Storage',
  'IndexedDB', 'Service Worker', 'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache',
  'DawnWebGPUCache', 'History', 'History-journal', 'Login Data', 'Login Data-journal',
  'Web Data', 'Web Data-journal', 'Visited Links', 'Sessions', 'File System',
  'Service Worker', 'Site Characteristics Database', 'GCM Store',
])

function regionKeywords(region) {
  return (region?.keywords || []).map(String).filter(Boolean)
}

function kindOf(href) {
  if (/youtube\.com|youtu\.be/.test(href)) return 'youtube'
  if (/blog\.naver|cafe\.naver|m\.blog\.naver/.test(href)) return 'blog'
  if (/daum\.net|tistory\.com/.test(href)) return 'blog'
  return 'page'
}

async function collectLinks(page) {
  return page.$$eval('a[href^="http"]', (as) =>
    as.map((a) => a.href).filter((h) => h && h.startsWith('http')),
  ).catch(() => [])
}

function isNetFail(e) {
  const m = String(e?.message || e || '')
  return /ERR_TIMED_OUT|ETIMEDOUT|ECONNRESET|Timeout \d+ms|chrome-error|ERR_PROXY|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_TUNNEL|ERR_EMPTY|interrupted by another navigation|net::ERR_/i.test(m)
}

function siteOf(url) {
  try {
    return new URL(url).host
  } catch {
    return String(url || '').slice(0, 48)
  }
}

function netCode(e) {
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

function proxyHost(proxy) {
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
async function attachTrafficMeter(page) {
  const byType = Object.create(null)
  const proxyByUrl = new Map()
  const meta = new Map() // requestId → { url, type }
  const localUrls = new Set() // fulfill로 준 URL (origin+path) — CDP proxy 집계에서 제외
  let proxyBytes = 0
  let client
  const norm = (raw) => {
    try { return new URL(raw).origin + new URL(raw).pathname } catch { return String(raw || '') }
  }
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
    const m = meta.get(id) || { url: '(unknown)', type: 'other' }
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
      const cur = meta.get(e.requestId) || { url: '(unknown)', type: 'other' }
      const raw = e.response?.url || cur.url
      const type = String(e.type || cur.type || 'Other').toLowerCase()
      meta.set(e.requestId, { url: norm(raw), type })
    })
    client.on('Network.loadingFinished', (e) => add(e.requestId, e.encodedDataLength || 0))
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

function fmtMB(n) {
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
function installNetErrorLog(page, note, { allowImages }) {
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

function samePlacePath(want, got) {
  try {
    const a = new URL(want)
    const b = new URL(got)
    return a.hostname === b.hostname && a.pathname === b.pathname
  } catch {
    return false
  }
}

async function gotoSafe(page, url, timeout = 30000, note) {
  if (isJunkHref(url) || isAdHref(url)) return false
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout })
      const landed = page.url()
      const blocked = await pageLooksBlocked(page)
      if (isBadPage(landed) || blocked) {
        note?.(
          `연결 실패: ${siteOf(url)} · ${/chrome-error/i.test(landed) ? 'chrome-error' : blocked ? '접속불가' : siteOf(landed)}`,
        )
        return false
      }
      return true
    } catch (e) {
      if (e?.name === 'AbortError') throw e
      const msg = String(e?.message || e)
      // 클릭·SPA와 goto 겹치면 interrupted — 이미 목적지면 OK, 아니면 재시도
      if (/interrupted by another navigation/i.test(msg)) {
        await sleep(350 + attempt * 250)
        const landed = page.url()
        if (samePlacePath(url, landed) && !isBadPage(landed) && !(await pageLooksBlocked(page))) {
          return true
        }
        continue
      }
      if (isNetFail(e)) {
        note?.(`연결 실패: ${siteOf(url)} · ${netCode(e)}`)
        return false
      }
      throw e
    }
  }
  note?.(`연결 실패: ${siteOf(url)} · nav-interrupted`)
  return false
}

// Naver Place "내 위치 확인" 팝업은 Chromium 권한 UI — 클릭 불가, grant으로 처리.
async function allowLocation(context) {
  await context.setGeolocation({ latitude: 37.5665, longitude: 126.978, accuracy: 80 }).catch(() => {})
  await context.grantPermissions(['geolocation']).catch(() => {})
  for (const origin of [
    'https://m.place.naver.com',
    'https://map.naver.com',
    'https://pcmap.place.naver.com',
    'https://www.naver.com',
  ]) {
    await context.grantPermissions(['geolocation'], { origin }).catch(() => {})
  }
}

// 네이버맵/전화 앱 스키마·런치 URL은 Chromium "앱 선택" 모달 → 자동화 정지. 네트워크·스키마 모두 차단.
async function blockAppLaunches(page) {
  const deny = (route) => route.abort().catch(() => {})
  for (const pat of [
    '**/nmap.place.naver.com/**',
    '**/launchApp/**',
    '**/intent:**',
    'tel:**',
    'sms:**',
    'nmap:**',
    'navermaps:**',
    'intent:**',
    'market:**',
  ]) {
    await page.route(pat, deny).catch(() => {})
  }
}

const APP_HREF_RE = /^(tel:|sms:|mailto:|intent:|nmap:|navermaps:|market:|ispmobile:)/i
const APP_URL_RE = /launchApp|nmap\.place\.naver\.com|intent:/i

/** 페이지 안에서 도는 방어막. evaluate(지금 페이지)와 addInitScript(이후 모든 이동)에 같이 쓴다. */
function appShield([appSrc, urlSrc]) {
  const APP = new RegExp(appSrc, 'i')
  const APPU = new RegExp(urlSrc, 'i')
  const bad = (h) => APP.test(h || '') || APPU.test(h || '')
  const rewrite = () => {
    let n = 0
    for (const a of document.querySelectorAll('a[href]')) {
      const h = a.getAttribute('href') || ''
      if (!bad(h)) continue
      if (!a.dataset.mmaOrigHref) a.dataset.mmaOrigHref = h
      if (h !== '#') a.setAttribute('href', '#')
      a.removeAttribute('target')
      n++
    }
    return n
  }
  if (!window.__mmaAppShield) {
    window.__mmaAppShield = true
    // href 는 '#' 인데 JS 가 location.href='tel:..' 로 보내는 버튼(전화·길찾기)도 잡는다
    const TAP = 'a[data-mma-tap],[data-mma-tap],[data-nlog-area*="call"],[data-for-biz-catcher*="callSource"],[data-nlog-area="map_btp.way"],[data-nlog-area*="route"]'
    document.addEventListener(
      'click',
      (e) => {
        const t = e.target
        const a = t?.closest?.('a')
        const h = a?.getAttribute('href') || ''
        const orig = a?.dataset?.mmaOrigHref || ''
        if (bad(h) || bad(orig) || t?.closest?.(TAP)) {
          e.preventDefault()
          e.stopImmediatePropagation()
        }
      },
      true,
    )
    const rawOpen = window.open.bind(window)
    window.open = (url, ...rest) => {
      const u = String(url || '')
      if (bad(u)) return null
      return rawOpen(url, ...rest)
    }
    // 스크립트가 직접 tel:/앱 주소로 이동하는 것도 취소
    try {
      window.navigation?.addEventListener('navigate', (e) => {
        if (bad(e.destination?.url) && e.cancelable) e.preventDefault()
      })
    } catch {}
    new MutationObserver(() => rewrite()).observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['href'],
    })
  }
  return rewrite()
}

async function disarmAllAppHrefs(page) {
  return page.evaluate(appShield, [APP_HREF_RE.source, APP_URL_RE.source]).catch(() => 0)
}

/** 이후 모든 페이지 이동에도 방어막을 먼저 깐다. */
async function installAppShield(page) {
  await page.addInitScript(appShield, [APP_HREF_RE.source, APP_URL_RE.source]).catch(() => {})
}

/** 전화/길찾기 버튼을 data-mma-tap 으로 마킹(disarm 후에도 클릭 가능). */
async function markPlaceTap(page, kind) {
  return page.evaluate((k) => {
    for (const el of document.querySelectorAll('[data-mma-tap]')) el.removeAttribute('data-mma-tap')
    const callSels = [
      'a[data-mma-orig-href^="tel:"]',
      'a[data-nlog-area*="call"]',
      'a[data-for-biz-catcher*="callSource"]',
      'a[href^="tel:"]',
    ]
    const waySels = [
      'a[data-nlog-area="map_btp.way"]',
      'a[data-nlog-area*="route"]',
      'a[data-nlog-area*="way"]',
      'a[data-mma-orig-href*="launchApp"]',
      'a[data-mma-orig-href*="nmap.place.naver.com"]',
      'a[href*="launchApp/route"]',
      'a[href*="nmap.place.naver.com"]',
    ]
    for (const sel of k === 'call' ? callSels : waySels) {
      const el = document.querySelector(sel)
      if (!el) continue
      const hit = el.closest?.('a') || el
      hit.setAttribute('data-mma-tap', k)
      hit.scrollIntoView({ block: 'center', inline: 'nearest' })
      return true
    }
    return false
  }, kind).catch(() => false)
}

// ABORT — 광고·지도·에디터·쇼핑·페북/GTM·페이헬프. 비콘(nlog 등)은 프록시로 통과.
function isTrackerUrl(url) {
  if (!url) return false
  return (
    /ad-creative\.pstatic\.net|ader\.naver|adcr\.naver|ad\.naver\.com|siape\.veta\.naver|veta\.naver|\/tveta\/|gfp-display|gfp_|\.glad\.|\/glad\//i.test(url) ||
    /(?:facebook\.net|facebook\.com|fbcdn\.net|doubleclick\.net|googlesyndication|googleadservices|googletagmanager|google-analytics|googletagservices|adservice\.google|pagead2\.googlesyndication)/i.test(url) ||
    /(?:scorecardresearch|hotjar|mixpanel|amplitude|segment\.com|braze|appsflyer)/i.test(url) ||
    /(?:map\.pstatic\.net|maps\.pstatic\.net|sstatic\.map|maps3(?:-gl)?\.js|openapi\/maps|editor-static\.pstatic)/i.test(url) ||
    /(?:map\.naver\.com|pcmap\.place\.naver\.com)\/.*\.(?:js|json|pbf|png|jpg)/i.test(url) ||
    /ncp-search\.pstatic\.net\/.*shopping|\/shopping-[a-f0-9]+\.js/i.test(url) ||
    /help\.pay\.naver|pay\.naver\.com\/(?:faq|help)/i.test(url)
  )
}

function isHeavyType(t, url) {
  return t === 'script' || t === 'stylesheet' || t === 'font' || t === 'image' || t === 'media' || /\.wasm(?:\?|$)/i.test(url)
}

/** 마케팅 필수만 프록시. 나머지 GET → 캐시/직행(실패 시 heavy는 abort). */
async function installWarmRoutes(page, { allowImages, traffic }) {
  const aborted = { image: 0, media: 0, font: 0, stylesheet: 0, tracker: 0 }
  let cacheHits = 0
  let cachePeers = 0
  let cacheNetwork = 0

  const fail = (route, heavy) => (heavy ? route.abort() : route.continue()).catch(() => {})
  const fulfill = (route, url, body, contentType, tag, heavy) => {
    traffic?.markLocal?.(url)
    return route.fulfill({
      status: 200,
      contentType,
      body,
      headers: {
        'content-type': contentType,
        'cache-control': 'public, max-age=86400',
        'x-mma-cache': tag,
      },
    }).catch(() => fail(route, heavy))
  }

  await page.route('**/*', async (route) => {
    const req = route.request()
    const t = req.resourceType()
    const url = req.url()
    if (isTrackerUrl(url)) {
      aborted.tracker++
      return route.abort().catch(() => {})
    }
    if (!allowImages && (t === 'image' || t === 'media' || t === 'font' || t === 'stylesheet')) {
      // nlog/ntm/lcs/wcs 비콘(gif 등)은 유입 지표용 — 이미지 절약 대상에서 제외
      if ((t === 'image' || t === 'media') && mustProxyNaver(url, t)) {
        return route.continue().catch(() => {})
      }
      aborted[t]++
      return route.abort().catch(() => {})
    }
    const method = req.method()
    if ((method !== 'GET' && method !== 'HEAD') || mustProxyNaver(url, t)) {
      return route.continue().catch(() => {})
    }

    const heavy = isHeavyType(t, url)
    try {
      if (shouldCacheAsset(url, t)) {
        const got = await cacheGetOrLoad(url, async () => {
          const direct = await fetchAssetDirect(url)
          if (!direct?.body?.length) return null
          traffic?.addDirect?.(direct.body.length)
          return direct
        })
        if (!got) return fail(route, heavy)
        if (got.source === 'cache') cacheHits++
        else if (got.source === 'peer') cachePeers++
        else cacheNetwork++
        if (got.source === 'cache' || got.source === 'peer') traffic?.addCache?.(got.bytes)
        return fulfill(route, url, got.body, got.contentType, got.source === 'network' ? 'MISS' : 'HIT', heavy)
      }

      const direct = await fetchAssetDirect(url)
      if (!direct?.body?.length) return fail(route, heavy)
      traffic?.addDirect?.(direct.body.length)
      cacheNetwork++
      return fulfill(route, url, direct.body, direct.contentType, 'DIRECT', heavy)
    } catch {
      return fail(route, heavy)
    }
  }).catch(() => {})

  return {
    aborted,
    cacheNote: () => {
      const s = cacheStats()
      return { cacheHits, cachePeers, cacheNetwork, diskFiles: s.files, diskBytes: s.bytes, mem: s.mem }
    },
  }
}

/** 상세에서 전화·길찾기 실클릭. 앱 모달/네비 대기 없이 nlog 클릭만. */
async function mobilePlaceActions(human, page, rng, signal, note) {
  checkAbort(signal)
  await blockAppLaunches(page)
  await disarmAllAppHrefs(page)
  const before = page.url()
  const tapOpts = { waitForSelector: 4000, noWaitAfter: true, timeoutMs: 8000 }

  let called = false
  if (await markPlaceTap(page, 'call')) {
    await disarmAllAppHrefs(page)
    note?.('전화 탭 시도', false)
    called = await human.click('[data-mma-tap="call"]', tapOpts)
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('[data-mma-tap]')) el.removeAttribute('data-mma-tap')
    }).catch(() => {})
  }
  // 의도적 체류(통화 UI 흉내). 앱 모달에 걸린 게 아님.
  note?.(`전화 후 대기 · ${called ? 'OK' : '없음'}`, false)
  await sleep(between(rng, 8000, 13000), signal)
  if (await escapeAderOrError(page, note)) {
    /* 복귀 */
  } else if (!samePlacePath(before, page.url()) && !/\/place\/\d+/i.test(page.url())) {
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
  }

  await disarmAllAppHrefs(page)
  let way = false
  if (await markPlaceTap(page, 'way')) {
    await disarmAllAppHrefs(page)
    note?.('길찾기 탭 시도', false)
    way = await human.click('[data-mma-tap="way"]', tapOpts)
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('[data-mma-tap]')) el.removeAttribute('data-mma-tap')
    }).catch(() => {})
  }
  await sleep(between(rng, 1200, 2200), signal)
  if (await escapeAderOrError(page, note)) {
    /* 복귀 */
  } else if (way && !/\/place\/\d+/i.test(page.url())) {
    await sleep(between(rng, 1500, 3000), signal)
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {})
  }
  await recoverStuckPage(page, note, signal)
  return { called, way }
}

async function pageResponds(page, signal, ms = 4000) {
  return Promise.race([
    page.evaluate(() => true).then(() => true, () => false),
    sleep(ms, signal).then(() => false, () => false),
  ])
}

/** 앱 선택 취소 뒤 CDP가 멈추면 뒤로 가서 세션 제한까지 기다리지 않게 한다. */
async function recoverStuckPage(page, note, signal) {
  if (await pageResponds(page, signal)) return true
  note?.(`페이지 응답 없음 · ${(page.url() || '').slice(0, 70)}`, true)
  await Promise.race([
    page.goBack({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {}),
    sleep(9000, signal).then(() => {}, () => {}),
  ])
  return pageResponds(page, signal)
}

/** 둘러보기: 페이지 안 링크 실클릭. 실패 시에만 goto 폴백. */
async function openHref(human, href, visited, actions, rng, stayMin, stayMax, note) {
  const page = human.page
  if (!href || visited.has(href) || isAdHref(href) || isJunkHref(href)) return false
  visited.add(href)
  const before = page.url()
  const clicked = await page.evaluate((want) => {
    const as = [...document.querySelectorAll('a[href]')]
    const a =
      as.find((x) => x.href === want) ||
      as.find((x) => {
        try {
          return decodeURIComponent(x.href) === decodeURIComponent(want)
        } catch {
          return false
        }
      })
    if (!a) return false
    a.setAttribute('data-mma-open', '1')
    return true
  }, href).catch(() => false)
  let ok = false
  if (clicked) {
    ok = await human.click('[data-mma-open="1"]', { waitForSelector: 5000 })
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('[data-mma-open]')) el.removeAttribute('data-mma-open')
    }).catch(() => {})
  }
  if (!ok) {
    note?.(`둘러보기 클릭 실패 · ${siteOf(href)}`, false)
    return false
  }
  await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {})
  if (isBadPage(page.url()) || (await human.bailIfJunk())) {
    if (page.url() !== before) await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
    return false
  }
  actions.push({ do: 'open', kind: kindOf(href), url: href, via: ok ? 'click' : 'goto' })
  await human.read(stayMin, stayMax)
  return true
}

function isPlaceHref(href) {
  return /map\.naver\.com\/p\/entry\/place\/\d+|m\.place\.naver\.com\/place\/\d+|pcmap\.place\.naver\.com|place\.naver\.com\/place\/\d+/i.test(
    href || '',
  )
}

// 모바일 플레이스 목록 한 화면에 대략 이만큼(페이지·무한스크롤 추정용).
const PLACE_LIST_PAGE = 15

// 목록 DOM에서 gdid 일반(비광고) 제목 링크만 data-mma-hit. 광고·사진 클릭 안 함.
async function markPlaceListLink(page, gdid) {
  return page.evaluate((id) => {
    const noise = (href) => /\/photo(?:\?|$|\/)|\/review|tel:|booking|search\.naver\.com|map\.naver\.com/i.test(String(href || ''))
    const from = (a) => {
      try {
        const nlog = JSON.parse(a.getAttribute('data-nlog-params') || '{}')
        if (nlog.gdid) return String(nlog.gdid)
        if (nlog.place_id) return String(nlog.place_id)
      } catch { /* */ }
      const s = a.href || ''
      const m = s.match(/place\/(\d+)/)
      if (m) return m[1]
      try {
        const fu = new URL(s).searchParams.get('fu')
        if (fu) {
          const fm = decodeURIComponent(fu).match(/place\/(\d+)/)
          if (fm) return fm[1]
        }
      } catch { /* */ }
      return ''
    }
    const isAd = (a) => {
      const href = a.href || ''
      if (/ader\.naver|adcr\.naver|ad\.naver\.com|n_media=|n_ad=|nad-a\d+|PLACE_AD|DPLACE_AD|clid=image/i.test(href)) return true
      const area = a.getAttribute('data-nlog-area') || ''
      if (/(^|[._])ad([._]|$)|power|sponsor|광고/i.test(area)) return true
      try {
        const nlog = JSON.parse(a.getAttribute('data-nlog-params') || '{}')
        if (nlog.is_ad === true || nlog.is_ad === 'true') return true
      } catch { /* */ }
      const card = a.closest('li, article, [data-id], [class*="item"], [class*="Item"]')
      if (card) {
        const head = (card.textContent || '').slice(0, 120)
        if (/광고/.test(head) && card.querySelector('.place_blind')) return true
        if ([...card.querySelectorAll('a[href]')].some((x) => /ader\.naver|adcr\.naver/i.test(x.href || ''))) return true
      }
      return false
    }
    const isTitle = (a) => {
      if (a.matches?.('a.place_thumb, a.o4OXw, a.shIIU, .place_thumb a')) return false
      if (noise(a.href)) return false
      if (a.matches?.('a.XCvzh, a.nyHXH, a.place_bluelink')) return true
      if (a.querySelector?.('.nuCTT, .place_bluelink, [class*="TYaxT"]')) return true
      return false
    }
    for (const el of document.querySelectorAll('[data-mma-hit]')) el.removeAttribute('data-mma-hit')
    const anchors = [...document.querySelectorAll('a[href], a[data-nlog-params]')]
      .filter((a) => from(a) === id && !isAd(a) && !noise(a.href))
    const pick = anchors.find(isTitle) || anchors.find((a) => !a.classList?.contains('place_thumb')) || null
    if (!pick) return false
    const card = pick.closest('li.UISbl, li, article, [data-id], [class*="item"], [class*="Item"]') || pick.parentElement || pick
    const title =
      card.querySelector?.('a.XCvzh, a.nyHXH, a.place_bluelink, .nuCTT, [class*="TYaxT"]') ||
      pick
    // span.nuCTT면 부모 a.XCvzh에 마킹(클릭 안정)
    const hitEl = title.closest?.('a[href]') || title
    if (noise(hitEl.href) || hitEl.classList?.contains('place_thumb')) return false
    hitEl.setAttribute('data-mma-hit', '1')
    hitEl.scrollIntoView({ block: 'center', inline: 'nearest' })
    return true
  }, String(gdid)).catch(() => false)
}

function urlHasGdid(url, gdid) {
  return new RegExp(`(?:place|entry/place)/${gdid}(?:\\D|$)`).test(String(url || ''))
}

/** 상세 홈만 인정. /photo·/review 랜딩은 실패. */
function urlIsPlaceHome(url, gdid) {
  const u = String(url || '')
  if (!urlHasGdid(u, gdid)) return false
  if (/\/place\/\d+\/(?:photo|review)(?:\?|$|\/)/i.test(u)) return false
  return true
}

/** 목록 카드 실클릭 → 상세. goto 금지. 목표 gdid 홈만 인정(/photo 거부). */
async function clickPlaceFromList(human, page, gdid, note) {
  if (!(await markPlaceListLink(page, gdid))) {
    note?.(`목록 클릭 실패 · gdid ${gdid} 링크 없음`, true)
    return false
  }
  // 클릭 직전에 광고·썸네일 아닌지 한 번 더
  const safe = await page.evaluate(() => {
    const el = document.querySelector('[data-mma-hit="1"]')
    if (!el) return false
    const href = el.href || el.getAttribute?.('href') || ''
    if (/ader\.naver|adcr\.naver|clid=image|\/photo(?:\?|$|\/)/i.test(href)) {
      el.removeAttribute('data-mma-hit')
      return false
    }
    return true
  }).catch(() => false)
  if (!safe) {
    note?.(`목록 클릭 실패 · gdid ${gdid} 광고/사진 링크`, true)
    return false
  }
  const ok = await human.click('[data-mma-hit="1"]', { waitForSelector: 8000 })
  if (!ok) {
    note?.(`목록 클릭 실패 · gdid ${gdid}`, true)
    return false
  }
  await page.waitForURL((u) => urlIsPlaceHome(u, gdid), { timeout: 20000 }).catch(() => {})
  await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {})
  if (await escapeAderOrError(page, note)) return false
  if (!urlIsPlaceHome(page.url(), gdid)) {
    note?.(`잘못된 플레이스 · 기대 ${gdid} · ${page.url()}`, true)
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {})
    return false
  }
  return true
}

/** 상세 진입 직후 배너·동의 닫기 (녹음: 나중에 할게요 / 30일 보지 않기). */
async function dismissPlacePopups(page) {
  for (let i = 0; i < 3; i++) {
    const hit = await page.evaluate(() => {
      const wants = ['나중에 할게요', '30일동안 보지 않기', '30일 동안 보지 않기']
      for (const t of wants) {
        const el = [...document.querySelectorAll('a, button')].find((e) =>
          (e.textContent || '').replace(/\s+/g, '').includes(t.replace(/\s+/g, '')),
        )
        if (el) {
          el.click()
          return t
        }
      }
      return ''
    }).catch(() => '')
    if (!hit) break
    await sleep(400)
  }
}

/** 로딩 중 false empty 방지 — place 링크 또는 확정 빈문구만. */
function placeListEmpty(page) {
  return page.evaluate(() => {
    const places = document.querySelectorAll(
      'a[href*="/place/"], a[href*="ader.naver"][href*="place"], li.UISbl',
    ).length
    if (places >= 2) return false
    const t = (document.body?.innerText || '').replace(/\s+/g, ' ')
    if (/로딩|불러오는|Loading/i.test(t) && places === 0) return false
    return /조건에 맞는 업체가 없습니다/.test(t)
  }).catch(() => false)
}

/** 'ok' | 'empty' | 'pending' — 빈문구 플래시(하이드레이션)는 1.5초 유지될 때만 empty. */
async function waitPlaceListReady(page, signal, timeoutMs = 8000) {
  const start = Date.now()
  let emptySince = 0
  while (Date.now() - start < timeoutMs) {
    checkAbort(signal)
    const state = await page.evaluate(() => {
      const places = document.querySelectorAll(
        'a[href*="/place/"], a[href*="ader.naver"][href*="fu="], li.UISbl',
      ).length
      if (places >= 2) return 'ok'
      const t = (document.body?.innerText || '').replace(/\s+/g, ' ')
      if (/로딩|불러오는|Loading/i.test(t)) return 'pending'
      if (/조건에 맞는 업체가 없습니다/.test(t)) return 'empty'
      return 'pending'
    }).catch(() => 'pending')
    if (state === 'ok') return 'ok'
    if (state === 'empty') {
      if (!emptySince) emptySince = Date.now()
      if (Date.now() - emptySince >= 1500) return 'empty'
    } else {
      emptySince = 0
    }
    await sleep(350, signal)
  }
  return (await placeListEmpty(page)) ? 'empty' : 'ok'
}

function onPlaceListUrl(url) {
  return /m\.place\.naver\.com\/.*list/i.test(url || '') && !/[?&]filter/i.test(url || '')
}

async function waitPlaceExpanded(page, signal, timeoutMs = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    checkAbort(signal)
    if (onPlaceListUrl(page.url())) return true
    const open = await page.evaluate(() => {
      const vis = (el) => {
        if (!el) return false
        const r = el.getBoundingClientRect()
        return r.width >= 8 && r.height >= 8
      }
      if (vis(document.querySelector('a.MW2VZ'))) return false
      return [...document.querySelectorAll('div.HhZL8 > a._rbL3, a._rbL3')].some((a) =>
        vis(a) && /m\.place\.naver\.com\/[^?\s]*list/i.test(a.href || '') && !/[?&]filter/i.test(a.href || ''),
      )
    }).catch(() => false)
    if (open) return true
    await sleep(300, signal)
  }
  return false
}

async function waitPlaceListUrl(page, signal, timeoutMs = 12000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    checkAbort(signal)
    if (onPlaceListUrl(page.url())) return true
    await sleep(250, signal)
  }
  return onPlaceListUrl(page.url())
}

async function clickMarkedList(human, page, note, signal, mode) {
  const box = await Promise.race([
    page.evaluate(() => {
      const el = document.querySelector('[data-mma-list="1"]')
      if (!el) return null
      el.scrollIntoView({ block: 'center', inline: 'nearest' })
      const r = el.getBoundingClientRect()
      return {
        tag: el.tagName,
        cls: String(el.className || '').slice(0, 40),
        w: Math.round(r.width),
        h: Math.round(r.height),
        text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24),
      }
    }),
    sleep(8000, signal).then(() => null, () => null),
  ]).catch(() => null)
  note?.(`목록 클릭 대상 · ${box ? `${box.tag}.${box.cls} ${box.w}x${box.h} ${box.text}` : '없음'}`, false)
  if (!box) return false
  const clicked = await human.click('[data-mma-list="1"]', {
    waitForSelector: 6000,
    noWaitAfter: true,
    timeoutMs: 12000,
  })
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('[data-mma-list]')) el.removeAttribute('data-mma-list')
  }).catch(() => {})
  await sleep(400, signal)
  const ok = mode === 'expand'
    ? await waitPlaceExpanded(page, signal)
    : await waitPlaceListUrl(page, signal)
  if (!ok) {
    note?.(`목록 클릭 미확인 · ${mode} · 클릭 ${clicked ? '됨' : '실패'} · ${(page.url() || '').slice(0, 70)}`, false)
    return false
  }
  if (!clicked) note?.(`목록 클릭 확인 · ${mode} · 클릭 반환은 실패`, false)
  await escapeAderOrError(page, note)
  return true
}

async function markPlaceListEntry(page, mode) {
  return page.evaluate((want) => {
    const badHref = (h) => /ader\.naver|adcr\.naver|clid=image|\/photo|booking/i.test(h || '')
    const listOk = (h) =>
      /m\.place\.naver\.com\/[^?\s]*list/i.test(h || '') &&
      !badHref(h) &&
      !/[?&]filter/i.test(h || '')
    const visible = (el) => {
      if (!el) return false
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      return r.width >= 8 && r.height >= 8 && cs.display !== 'none' && cs.visibility !== 'hidden'
    }
    const brief = (el) => {
      const r = el.getBoundingClientRect()
      return `${el.tagName}.${String(el.className || '').slice(0, 20)} ${Math.round(r.width)}x${Math.round(r.height)}`
    }
    if (want === 'expand') {
      const cands = [...document.querySelectorAll('a, button, span, div[role="button"]')]
        .filter((n) => (n.textContent || '').replace(/\s+/g, ' ').trim() === '펼쳐서 더보기')
        .map((n) => brief(n))
      const prefer = [...document.querySelectorAll('a.MW2VZ')].find((a) => visible(a))
      const expand = prefer || [...document.querySelectorAll('a, button, div[role="button"]')].find((n) => {
        const t = (n.textContent || '').replace(/\s+/g, ' ').trim()
        if (t !== '펼쳐서 더보기') return false
        if (!visible(n)) return false
        const card = n.closest?.('li, article, .bx, [class*="item"]')
        if (card && /광고/.test((card.textContent || '').slice(0, 80))) return false
        const href = n.getAttribute?.('href') || n.closest?.('a')?.href || ''
        if (badHref(href) || /[?&]filter/i.test(href)) return false
        return true
      })
      if (!expand) return { kind: '', cands }
      const hit = expand.closest?.('a[href]') || expand
      if (!visible(hit)) return { kind: '', cands, skip: brief(hit) }
      hit.setAttribute('data-mma-list', '1')
      hit.scrollIntoView({ block: 'center', inline: 'nearest' })
      return { kind: 'expand', pick: brief(hit), cands }
    }
    const listCands = [...document.querySelectorAll('a[href]')]
      .filter((a) => /m\.place\.naver\.com\/[^?\s]*list/i.test(a.href || ''))
      .slice(0, 6)
      .map((a) => `${brief(a)} ${(a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 16)} ${(a.href || '').includes('filter') ? 'FILTER' : 'ok'}`)
    const more =
      [...document.querySelectorAll('div.HhZL8 > a._rbL3, a._rbL3')].find((a) => visible(a) && listOk(a.href || '')) ||
      [...document.querySelectorAll('a[href]')].find((a) => {
        if (!visible(a) || !listOk(a.href || a.getAttribute('href') || '')) return false
        const t = (a.textContent || '').replace(/\s+/g, ' ').trim()
        return t === '더보기' || a.classList?.contains('_rbL3')
      }) ||
      [...document.querySelectorAll('a[href]')].find((a) => visible(a) && listOk(a.href || ''))
    if (!more) return { kind: '', cands: listCands }
    more.setAttribute('data-mma-list', '1')
    more.scrollIntoView({ block: 'center', inline: 'nearest' })
    return { kind: 'list', pick: brief(more), href: (more.href || '').slice(0, 90), cands: listCands }
  }, mode).catch((e) => ({ kind: '', err: String(e?.message || e) }))
}

/** ader·광고사진「더보기」·에러페이지면 즉시 뒤로. */
async function escapeAderOrError(page, note) {
  const u = page.url() || ''
  const bad =
    /ader\.naver|adcr\.naver|ad\.naver\.com/i.test(u) ||
    /chrome-error:\/\//i.test(u) ||
    (await page.evaluate(() => /사이트에 연결할 수 없음|ERR_FAILED|ERR_BLOCKED|ERR_ABORTED/i.test(
      (document.body?.innerText || '').slice(0, 800),
    )).catch(() => false))
  if (!bad) return false
  note?.(`광고/에러 URL 이탈 · ${u.slice(0, 80)}`, true)
  await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
  if (/ader\.naver|chrome-error:/i.test(page.url() || '')) {
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
  }
  return true
}

/** 모바일: 검색 →「펼쳐서 더보기」→ 필터 없는 list 링크 실클릭. goto 없음. */
async function openMobilePlaceList(human, page, query, note, signal) {
  const searched = await human.search('naver', query, { mobile: true, note })
  if (!searched) {
    note?.(`검색 실패 · ${query}`, false)
    return false
  }
  checkAbort(signal)
  await escapeAderOrError(page, note)
  note?.(`검색 후 URL · ${(page.url() || '').slice(0, 90)}`, false)

  if (/m\.place\.naver\.com\/.*list/i.test(page.url() || '') && !/[?&]filter/i.test(page.url() || '')) {
    const ready = await waitPlaceListReady(page, signal)
    if (ready === 'ok') {
      note?.(`목록 클릭 진입 · already · ${query}`, false)
      return true
    }
  }

  const expanded = await markPlaceListEntry(page, 'expand')
  note?.(`펼침 후보 · ${(expanded?.cands || []).join(' | ') || '없음'}${expanded?.pick ? ` · 선택 ${expanded.pick}` : ''}`, false)
  if (expanded?.kind) {
    note?.(`펼쳐서 더보기 클릭 · ${query}`, false)
    if (!(await clickMarkedList(human, page, note, signal, 'expand'))) {
      note?.(`펼쳐서 더보기 클릭 실패 · ${query} · ${(page.url() || '').slice(0, 70)}`, false)
      return false
    }
    note?.(`펼침 후 URL · ${(page.url() || '').slice(0, 90)}`, false)
  } else {
    note?.(`펼쳐서 더보기 없음 · ${query}`, false)
  }

  if (/m\.place\.naver\.com\/.*list/i.test(page.url() || '') && !/[?&]filter/i.test(page.url() || '')) {
    const ready = await waitPlaceListReady(page, signal)
    if (ready === 'ok') {
      note?.(`목록 클릭 진입 · expand · ${query}`, false)
      return true
    }
  }

  const listed = await markPlaceListEntry(page, 'list')
  note?.(`목록링크 후보 · ${(listed?.cands || []).join(' | ') || '없음'}${listed?.pick ? ` · 선택 ${listed.pick}` : ''}`, false)
  if (!listed?.kind) {
    note?.(`목록 링크 없음 · ${query} · ${(page.url() || '').slice(0, 70)}`, false)
    return false
  }
  if (!(await clickMarkedList(human, page, note, signal, 'list'))) {
    note?.(`목록 클릭 실패 · ${query} · ${(page.url() || '').slice(0, 70)}`, false)
    return false
  }
  if (/[?&]filter/i.test(page.url() || '')) {
    note?.(`목록 필터 URL · 뒤로 · ${(page.url() || '').slice(0, 90)}`, false)
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
    return false
  }
  if (!/m\.place\.naver\.com\/.*list/i.test(page.url() || '')) {
    note?.(`목록 미진입 · ${page.url().slice(0, 80)} · ${query}`, false)
    return false
  }
  const ready = await waitPlaceListReady(page, signal)
  if (ready === 'ok') {
    note?.(`목록 클릭 진입 · list · ${query}`, false)
    return true
  }
  note?.(`목록 클릭 후 빈 · ${query} · ${(page.url() || '').slice(0, 70)}`, false)
  return false
}

/** m.place 목록은 body.prevent_scroll → #_list_scroll_container(.ir3Ik)만 스크롤됨. */
async function scrollPlaceListDown(page, rng, signal) {
  const step = between(rng, 700, 1400)
  await page.evaluate((px) => {
    const delta = Math.max(500, px | 0)
    const roots = [
      document.querySelector('#_list_scroll_container'),
      document.querySelector('.ir3Ik'),
      document.querySelector('.copUI'),
      document.querySelector('[id*="scroll_container"]'),
      document.querySelector('.place_business_list_wrapper'),
      document.querySelector('[class*="list_wrapper"]'),
      document.scrollingElement,
      document.documentElement,
      document.body,
    ].filter(Boolean)
    for (const el of roots) {
      try {
        const before = el.scrollTop || 0
        if (typeof el.scrollBy === 'function') el.scrollBy(0, delta)
        else el.scrollTop = before + delta
        if ((el.scrollTop || 0) !== before) {
          el.dispatchEvent(new Event('scroll', { bubbles: true }))
          return true
        }
      } catch { /* */ }
    }
    try { window.scrollBy(0, delta) } catch { /* */ }
    return false
  }, step).catch(() => false)
  const box = await page
    .locator('#_list_scroll_container, .ir3Ik, .place_business_list_wrapper')
    .first()
    .boundingBox()
    .catch(() => null)
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + Math.min(220, box.height / 2)).catch(() => {})
    await page.mouse.wheel(0, step).catch(() => {})
  }
  await sleep(between(rng, 180, 380), signal)
}

/** 목표 gdid가 풀에서 어떤 상태인지 (관측용). */
function describeTargetInPool(pool, missed) {
  const bits = []
  for (const id of missed || []) {
    const h = pool.find((x) => x.gdid === id)
    if (!h) bits.push(`${id}=없음`)
    else if (h.ad) bits.push(`${id}=광고만`)
    else {
      const org = pool.filter((x) => !x.ad)
      const rank = org.findIndex((x) => x.gdid === id) + 1
      bits.push(`${id}=일반${rank || '?'}`)
    }
  }
  return bits.join(' · ') || '목표없음'
}

/** 같은 목록에서 스크롤·다음페이지로 일반 gdid를 찾을 때까지. */
async function huntListForHit(human, page, collect, pickHit, rng, signal, hardStop, { maxRounds = 24, note, missed = [] } = {}) {
  let pool = []
  let stagnant = 0
  let lastLog = 0
  for (let round = 0; round < maxRounds && Date.now() < hardStop; round++) {
    checkAbort(signal)
    if (await placeListEmpty(page)) {
      note?.(`헌트 중단 · 빈목록 · r${round}`, false)
      return { hit: null, pool }
    }
    const before = pool.length
    const beforeAds = new Set(pool.filter((h) => h.ad).map((h) => h.gdid))
    pool = mergePlaceHits(pool, await collect())
    // 광고→일반 전환 로그 (목표만)
    for (const id of missed) {
      if (beforeAds.has(id)) {
        const now = pool.find((h) => h.gdid === id)
        if (now && !now.ad) note?.(`목표 광고→일반 · ${id} · r${round}`, false)
      }
    }
    let hit = pickHit(pool)
    if (hit) return { hit, pool }
    for (let s = 0; s < between(rng, 1, 2); s++) {
      await scrollPlaceListDown(page, rng, signal)
    }
    pool = mergePlaceHits(pool, await collect())
    hit = pickHit(pool)
    if (hit) return { hit, pool }
    if (pool.length <= before) stagnant++
    else stagnant = 0
    const org = pool.filter((h) => !h.ad).length
    const ads = pool.filter((h) => h.ad).length
    // 2라운드마다·정체 시 관측 로그
    if (round === 0 || round - lastLog >= 2 || stagnant >= 2) {
      lastLog = round
      note?.(
        `헌트 r${round} · 일반 ${org} · 광고 ${ads} · 정체 ${stagnant} · ${describeTargetInPool(pool, missed)}`,
        false,
      )
    }
    const advanced = await advancePlaceList(page, human, rng, signal)
    if (await escapeAderOrError(page, note)) {
      note?.(`헌트 ader이탈 · r${round}`, true)
      stagnant++
      continue
    }
    if (!advanced && stagnant >= 3 && round >= 4) {
      note?.(`헌트 정체종료 · r${round} · 일반 ${org} · ${describeTargetInPool(pool, missed)}`, false)
      break
    }
  }
  return { hit: null, pool }
}

// m.place 목록: 제목 링크 우선. 같은 gdid가 광고+일반이면 일반 우선(위 광고에 가려 목표 miss 방지).
function collectMobilePlaceHits(page) {
  return page.evaluate(() => {
    const by = new Map()
    const noise = (href) => /\/photo(?:\?|$|\/)|\/review|tel:|booking|search\.naver\.com|map\.naver\.com/i.test(String(href || ''))
    const from = (a) => {
      try {
        const nlog = JSON.parse(a.getAttribute('data-nlog-params') || '{}')
        if (nlog.gdid) return String(nlog.gdid)
        if (nlog.place_id) return String(nlog.place_id)
      } catch { /* */ }
      const s = a.href || ''
      const m = s.match(/\/place\/(\d+)/)
      if (m) return m[1]
      try {
        const fu = new URL(s).searchParams.get('fu')
        if (fu) {
          const fm = decodeURIComponent(fu).match(/\/place\/(\d+)/)
          if (fm) return fm[1]
        }
      } catch { /* */ }
      return ''
    }
    const isAd = (href, el) => {
      if (/ader\.naver|adcr\.naver|ad\.naver\.com|n_media=|n_ad=|nad-a\d+|PLACE_AD|DPLACE_AD|clid=image/i.test(href || '')) return true
      try {
        const nlog = JSON.parse(el.getAttribute('data-nlog-params') || '{}')
        if (nlog.is_ad === true || nlog.is_ad === 'true') return true
      } catch { /* */ }
      const area = el.getAttribute('data-nlog-area') || ''
      // mpl_vsl.result 는 일반. ad/power 만 광고로
      if (/(^|[._])ad([._]|$)|power|sponsor|광고/i.test(area)) return true
      const card = el.closest('li, article, [data-id]')
      if (card) {
        const head = (card.textContent || '').slice(0, 120)
        if (/광고/.test(head) && card.querySelector('.place_blind')) return true
        // 카드 안 ader 링크 있으면 광고 슬롯
        if ([...card.querySelectorAll('a[href]')].some((x) => /ader\.naver|adcr\.naver/i.test(x.href || ''))) return true
      }
      return false
    }
    const titleScore = (a) => {
      if (a.matches?.('a.place_thumb') || noise(a.href)) return -1
      if (a.matches?.('a.XCvzh, a.nyHXH, a.place_bluelink')) return 3
      if (a.querySelector?.('.nuCTT, .place_bluelink')) return 2
      if (!noise(a.href) && /\/place\/\d+(?:\?|$)/.test(a.href || '')) return 1
      return 0
    }
    const as = [...document.querySelectorAll('a[href], a[data-nlog-params]')]
      .map((a) => ({ a, score: titleScore(a), gdid: from(a) }))
      .filter((x) => x.gdid && x.score >= 0)
      // 일반(비광고)·제목점수 높은 순 — 같은 gdid면 일반이 먼저 채택되게
      .sort((x, y) => {
        const ax = isAd(x.a.href || '', x.a) ? 1 : 0
        const ay = isAd(y.a.href || '', y.a) ? 1 : 0
        if (ax !== ay) return ax - ay
        return y.score - x.score
      })
    for (const { a, gdid, score } of as) {
      const href = a.href || ''
      const ad = isAd(href, a)
      const prev = by.get(gdid)
      if (!prev) {
        by.set(gdid, { gdid, href, ad, score })
        continue
      }
      // 광고로 먼저 잡혔어도 일반 제목이 나오면 교체
      if (prev.ad && !ad) {
        prev.ad = false
        prev.href = href
        prev.score = score
      } else if (!prev.ad && ad) {
        /* keep organic */
      } else if (score > prev.score) {
        prev.href = href
        prev.score = score
      }
    }
    return [...by.values()].map(({ gdid, href, ad }) => ({ gdid, href, ad }))
  }).catch(() => [])
}

/** 스크롤·다음 페이지로 쌓인 목록 — 처음 본 순서. 같은 gdid가 나중에 일반으로 보이면 ad 해제·href 갱신. */
function mergePlaceHits(acc, next) {
  const out = acc ? [...acc] : []
  const by = new Map(out.map((h) => [h.gdid, h]))
  for (const h of next || []) {
    if (!h?.gdid) continue
    const prev = by.get(h.gdid)
    if (!prev) {
      by.set(h.gdid, h)
      out.push(h)
    } else if (prev.ad && !h.ad) {
      prev.ad = false
      if (h.href) prev.href = h.href
    }
  }
  return out
}

/** 순위는 광고 제외. 광고 카드면 ad:true. */
function placeRankInfo(pool, gdid, pageHint = 0) {
  const hit = pool.find((h) => h.gdid === gdid)
  const organic = pool.filter((h) => !h.ad)
  const adCount = pool.filter((h) => h.ad).length
  if (hit?.ad) {
    return {
      ad: true,
      rank: 0,
      listed: organic.length,
      adCount,
      page: pageHint || 0,
      pageSize: PLACE_LIST_PAGE,
      label: '광고',
    }
  }
  const onPage = organic.findIndex((h) => h.gdid === gdid) + 1
  const listed = organic.length
  let rank = onPage
  let page = pageHint > 0 ? pageHint : (rank > 0 ? Math.ceil(rank / PLACE_LIST_PAGE) : 0)
  if (pageHint > 1 && onPage > 0 && listed <= PLACE_LIST_PAGE + 2) {
    rank = (pageHint - 1) * PLACE_LIST_PAGE + onPage
    page = pageHint
  }
  return {
    ad: false,
    rank,
    listed: Math.max(listed, rank),
    adCount,
    page,
    pageSize: PLACE_LIST_PAGE,
    label: rank > 0 ? `일반 ${rank}위` : '일반',
  }
}

function formatPlaceRankNote(rankInfo) {
  if (rankInfo.ad) return '광고'
  const listed = rankInfo.listed > 0 ? ` · ${rankInfo.rank}/${rankInfo.listed}` : ''
  const ads = rankInfo.adCount > 0 ? ` · 광고 ${rankInfo.adCount}건` : ''
  const pg = rankInfo.page ? ` · ~${rankInfo.page}p` : ''
  return `${rankInfo.label}${listed}${ads}${pg}`
}

/** URL·페이지네이션 UI에서 현재 페이지 번호(없으면 0). */
function listPageHint(page) {
  return page.evaluate(() => {
    try {
      const m = String(location.href || '').match(/[?&]page=(\d+)/i)
      if (m) return Number(m[1]) || 0
    } catch { /* */ }
    const cur = document.querySelector('[aria-current="page"], .pagination .active, .Pagination .active, .Pager .on, a.on[href*="page"]')
    if (cur) {
      const n = parseInt(String(cur.textContent || '').replace(/\D/g, ''), 10)
      if (n > 0) return n
    }
    return 0
  }).catch(() => 0)
}

/** 페이지네이션만. 카드/필터「더보기」·광고는 절대 클릭 안 함. */
async function advancePlaceList(page, human, rng, signal) {
  const before = await page.evaluate(() => document.querySelectorAll('li.UISbl, a[href*="/place/"]').length).catch(() => 0)
  const clicked = await page.evaluate(() => {
    const next = document.querySelector(
      'a[rel="next"], .pagination a.next, .Pagination a.next, .Pager a.next, a.btn_next, button.btn_next',
    )
    if (next && !/이전|prev/i.test(`${next.getAttribute('aria-label') || ''} ${next.textContent || ''}`)) {
      next.click()
      return 'next'
    }
    // 숫자 페이지네이션: 현재+1
    const cur = document.querySelector('[aria-current="page"], .pagination .active, .Pagination .active, .Pager .on')
    if (cur) {
      const n = parseInt(String(cur.textContent || '').replace(/\D/g, ''), 10)
      if (n > 0) {
        const links = [...document.querySelectorAll('.pagination a, .Pagination a, .Pager a, a[href*="page="]')]
        const want = links.find((a) => parseInt(String(a.textContent || '').replace(/\D/g, ''), 10) === n + 1)
        if (want) {
          want.click()
          return `page${n + 1}`
        }
      }
    }
    return ''
  }).catch(() => '')
  if (clicked) {
    await sleep(between(rng, 500, 900), signal)
    return true
  }
  for (let i = 0; i < between(rng, 2, 3); i++) {
    await scrollPlaceListDown(page, rng, signal)
  }
  const after = await page.evaluate(() => document.querySelectorAll('li.UISbl, a[href*="/place/"]').length).catch(() => 0)
  return after > before
}

async function searchEngine(human, engine, query, actions, mobile, note) {
  const ok = await human.search(engine, query, { mobile, note })
  if (!ok) return false
  if (engine === 'google' && !/google\./i.test(human.page.url())) return false
  actions.push({
    do: 'search',
    engine,
    query,
    ...(engine === 'naver' ? { ui: mobile ? 'mobile' : 'pc' } : {}),
    persona: human.persona.pace,
  })
  return true
}

function isCommunityHref(href) {
  return /dcinside\.com|fmkorea\.com|youtube\.com|youtu\.be/i.test(href || '')
}

function usableLinks(links, visited) {
  return links
    .filter((h) => !isAdHref(h) && !isJunkHref(h) && !visited.has(h))
    .filter((h) => !/google\.[a-z.]+\/(maps|aclk|advanced_search|advanced_image_search)/.test(h))
    .filter((h) => !/search\.naver\.com|nid\.naver|m\.search\.naver|help\.pay\.naver|help\.naver|shopping\.naver|smartstore\.naver|msearch\.shopping/i.test(h))
}

function pickOpenHref(links, visited, rng) {
  const all = usableLinks(links, visited)
  const places = all.filter(isPlaceHref)
  if (places.length && rng() < 0.55) return pick(rng, places.slice(0, 12))
  const community = all.filter(isCommunityHref)
  if (community.length && rng() < 0.6) return pick(rng, community.slice(0, 15))
  return all.length ? pick(rng, all.slice(0, 20)) : ''
}

// 둘러보기: 구글 ~40% · 네이버 ~60%. 유튜브·디시·펨코 클릭 OK(비네이버 트래픽은 직행).
async function wanderBout(human, rng, signal, actions, visited, stayMin, stayMax, mobile, note) {
  const page = human.page
  const query = pick(rng, randomKeywords())
  const firstEngine = rng() < 0.4 ? 'google' : 'naver'
  let landed = await searchEngine(human, firstEngine, query, actions, mobile, note)
  if (!landed) {
    await sleep(between(rng, 2200, 5000), signal)
    const fallback = firstEngine === 'naver' ? 'google' : 'naver'
    landed = await searchEngine(human, fallback, query, actions, mobile, note)
  }
  if (!landed) {
    actions.push({ do: 'wanderSkip', reason: 'net', query })
    note?.(`둘러보기 스킵: 검색 엔진 실패 (${query})`)
    return
  }
  if (isBadPage(page.url()) || (await human.bailIfJunk())) {
    actions.push({ do: 'wanderSkip', reason: 'junk', url: page.url() })
    return
  }

  const opens = between(rng, 1, 3)
  for (let i = 0; i < opens; i++) {
    checkAbort(signal)
    await human.scroll(between(rng, 1, 3))
    const href = pickOpenHref(await collectLinks(page), visited, rng)
    if (!href) break
    await openHref(human, href, visited, actions, rng, stayMin, stayMax, note)
    if (isBadPage(page.url()) || (await human.bailIfJunk())) break
    if (rng() < 0.45) {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {})
      await human.think(400, 1400)
    }
  }
}

export function wipeBrowserData(profileDir) {
  const def = join(profileDir, 'user-data', 'Default')
  if (!existsSync(def)) return
  for (const name of readdirSync(def)) {
    if (WIPE.has(name)) {
      rmSync(join(def, name), { recursive: true, force: true })
    }
  }
}

async function regenPersona(dir, key, settings) {
  const old = readPersona(dir)
  const android = old?.deviceType === 'android'
  const kernel = String(old?.kernelVersion || defaultKernelVersion().version)
  const real = !!settings.real || android
  let init
  if (real) {
    if (!key) throw new Error('Antibrow API 키가 없어 지문을 다시 만들 수 없습니다')
    const device = await fetchRealDevice({ os: android ? 'android' : 'windows', key })
    init = { deviceType: android ? 'android' : 'desktop', device }
  } else {
    init = { deviceType: 'desktop', os: 'windows', hardware: 'generated' }
  }
  writePersona(dir, generatePersona(Number(kernel), kernel, init))
}

/**
 * @param {{ sessions: Map, start: Function, stop: Function, signal?: AbortSignal }} api
 */
export async function warm(params, api) {
  const { profile, key, headless, region } = params
  const signal = api.signal
  if (!profile) throw new Error('프로필 이름이 없습니다')
  if (!randomKeywords().length) throw new Error('랜덤 키워드가 없습니다')
  const localKeywords = regionKeywords(region)
  const huntKeywords = localKeywords.length ? localKeywords : randomKeywords()

  const warm = region.warm || {}
  const minutesMin = warm.minutesMin || 4
  const minutesMax = warm.minutesMax || 9
  const wanderRatio = warm.wanderRatio || 0.45
  const stayMin = warm.stayMin || 12
  const stayMax = warm.stayMax || 55
  const allowImages = warm.images === true
  const targets = (region.targetGdids || []).map(String)

  const seed = (Date.now() ^ (profile.length * 2654435761)) >>> 0
  const rng = mulberry32(seed)
  const totalMs = between(rng, minutesMin, minutesMax) * 60 * 1000
  // 목표가 있으면 헌트 최소 시간을 빼 두고 둘러보기. 시계가 목표 진입 전에 끝나지 않게.
  const HUNT_MIN_MS = 150_000
  const HUNT_RATIO_MIN = 0.35
  let wanderMs = Math.floor(totalMs * wanderRatio)
  if (targets.length) {
    const huntNeed = Math.max(HUNT_MIN_MS, Math.floor(totalMs * HUNT_RATIO_MIN))
    wanderMs = Math.min(wanderMs, Math.max(0, totalMs - huntNeed))
  }
  const wanderUntil = Date.now() + wanderMs
  let hardStop = Date.now() + totalMs

  const entry = entryOf(profile)
  const persona = entry && readPersona(entry.dir)
  const device = persona?.deviceType === 'android' ? 'android' : 'desktop'
  const ui = device === 'android' ? 'mobile' : 'pc'

  const startedAt = new Date().toISOString()
  const actions = []
  const visited = new Set()
  const targetsHit = []
  const weStarted = !api.sessions.has(profile)
  const note = (msg, fail) => api.note?.(msg, fail)

  if (weStarted) {
    await api.start({ profile, headless: !!headless, key })
  }
  const session = api.sessions.get(profile)
  if (!session) throw new Error('프로필을 켤 수 없습니다')
  const usingProxy = proxyHost(session.proxy || proxyOf(entry))
  note(
    `쿠키 쌓기 시작 · 프록시 ${usingProxy} · ${ui}` +
      (targets.length
        ? ` · 목표 ${targets.length}개 · 둘러보기 ${Math.round(wanderMs / 1000)}초 / 헌트≥${Math.round((totalMs - wanderMs) / 1000)}초`
        : ''),
    false,
  )

  const context = session.result.context
  await allowLocation(context)
  // 기존 탭 재사용 — 새 탭으로 시작하지 않음
  const page = context.pages()[0] || (await context.newPage())
  await ensureRemoteAssetCache(note)
  const traffic = await attachTrafficMeter(page)
  const routes = await installWarmRoutes(page, { allowImages, traffic })
  await blockAppLaunches(page)
  await installAppShield(page)
  installNetErrorLog(page, note, { allowImages })
  if (!allowImages) note('리소스 절약 · 이미지·영상·폰트·CSS 차단', false)
  note('정적 캐시 · 메모리공유·동시 fetch합치기', false)
  // createCursor는 첫 goto 전에
  const human = await createHuman(page, rng, signal)
  note(`사람 성격 · ${human.persona.pace} · scroll ${human.persona.scrollStyle}`, false)

  let lastResult = 'done'
  let aborted = false
  let netSkips = 0
  let netFails = 0
  let netLogged = 0
  let trafficSnap = null
  // 연결 실패는 활동 로그에만 (텔레그램 스팸 방지). 치명적일 때만 fail.
  const noteNet = (msg) => {
    netFails++
    if (signal?.aborted) return
    if (netLogged < 8 || netFails % 25 === 0) {
      note(msg, false)
      netLogged++
    }
  }
  try {
    if (!(await gotoSafe(page, 'https://www.naver.com/', 25000, noteNet))) {
      throw new Error(`프록시로 페이지를 열 수 없습니다 (${usingProxy})`)
    }
    if (await human.bailIfJunk()) {
      throw new Error(`프록시로 페이지를 열 수 없습니다 (${usingProxy})`)
    }
    await human.arrive()

    while (Date.now() < wanderUntil) {
      checkAbort(signal)
      const before = actions.length
      await wanderBout(human, rng, signal, actions, visited, stayMin, stayMax, ui === 'mobile', noteNet)
      if (actions.at(-1)?.do === 'wanderSkip') {
        netSkips++
        if (netSkips >= 3) throw new Error(`프록시로 페이지를 열 수 없습니다 (연속 타임아웃 · ${usingProxy})`)
        await sleep(between(rng, 1500, 3500), signal)
        continue
      }
      if (actions.length > before) netSkips = 0
    }

    const missed = [...targets]
    let huntFails = 0
    if (targets.length && missed.length) {
      const left = hardStop - Date.now()
      const need = Math.max(HUNT_MIN_MS, 90_000)
      if (left < need) {
        hardStop = Date.now() + need
        note(`헌트 시간 연장 · ${Math.round(need / 1000)}초 (목표 진입 보장)`, false)
      }
      note(`헌트 시작 · 목표 ${missed.length}개 · 남은 ${Math.round(Math.max(0, hardStop - Date.now()) / 1000)}초`, false)
    }
    // 목표 gdid 일반 카드만 진입. 목표 없으면 헌트 스킵(다른 업체 랜덤 진입 금지).
    while (Date.now() < hardStop && missed.length > 0) {
      checkAbort(signal)
      const query = pick(rng, huntKeywords)
      if (ui === 'mobile') {
        if (!(await openMobilePlaceList(human, page, query, noteNet, signal))) {
          huntFails++
          if (huntFails >= 5) break
          await sleep(between(rng, 1200, 2500), signal)
          continue
        }
        huntFails = 0
        actions.push({ do: 'search', engine: 'naver', ui: 'mobile', query, placeList: true })
        if (await human.bailIfJunk()) continue
        if (await placeListEmpty(page)) {
          actions.push({ do: 'huntMiss', ui: 'mobile', query, listed: 0, empty: true })
          note(`플레이스 빈목록 · ${query}`, false)
          await sleep(between(rng, 400, 800), signal)
          continue
        }
        // 목표가 있으면 목표 일반만. 없으면 아무 일반도 안 들어감(다른 업체 진입 금지).
        const pickHit = (p) => p.find((f) => missed.includes(f.gdid) && !f.ad) || null
        note(`목록 헌트 · ${query} · 목표 ${missed.join(',')}`, false)
        const { hit, pool } = await huntListForHit(
          human, page, () => collectMobilePlaceHits(page), pickHit, rng, signal, hardStop,
          { note, missed },
        )
        const pageHint = await listPageHint(page)
        if (!hit) {
          const org = pool.filter((h) => !h.ad).length
          const adCount = pool.filter((h) => h.ad).length
          const missPage = pageHint || (org ? Math.ceil(org / PLACE_LIST_PAGE) : 0)
          const why = describeTargetInPool(pool, missed)
          actions.push({
            do: 'huntMiss', ui: 'mobile', query, listed: org, page: missPage, adCount,
            targetStatus: why,
          })
          note(
            `플레이스 발견못함 · 일반 ${org}` + (missPage ? ` · ~${missPage}p` : '') +
              ` · 광고 ${adCount} · ${why} · ${query}`,
            false,
          )
          await sleep(between(rng, 1500, 2800), signal)
          continue
        }
        const rankInfo = placeRankInfo(pool, hit.gdid, pageHint)
        // 이미 목록에서 집었으면 시계와 무관하게 이번 진입은 끝까지
        if (hardStop - Date.now() < 90_000) hardStop = Date.now() + 120_000
        note(`목표 발견 · ${hit.gdid} · ${formatPlaceRankNote(rankInfo)} · ${query}`, false)
        note(`목록 클릭 시도 · ${hit.gdid} · ${hit.ad ? '광고카드' : '일반'} · ${(hit.href || '').slice(0, 60)}`, false)
        if (!(await clickPlaceFromList(human, page, hit.gdid, note))) {
          huntFails++
          note(`목록 클릭 실패 누적 · ${huntFails}/5 · ${hit.gdid}`, true)
          if (huntFails >= 5) break
          await sleep(between(rng, 1200, 2500), signal)
          continue
        }
        note(`목록 클릭 성공 · ${hit.gdid} · ${page.url().slice(0, 80)}`, false)
        await dismissPlacePopups(page)
        const home = page.url()
        await human.think(800, 1800)
        const taps = await mobilePlaceActions(human, page, rng, signal, note)
        actions.push({ do: 'placeTap', gdid: hit.gdid, call: taps.called, way: taps.way })
        note(`플레이스 탭: 전화 ${taps.called ? 'OK' : '없음'} · 길찾기 ${taps.way ? 'OK' : '없음'}`, false)
        const alive = await recoverStuckPage(page, note, signal)
        const tabsPresent = alive
          ? await Promise.race([
            page.$$eval('a[href*="/place/"]', (as, id) => {
              const names = new Set()
              for (const a of as) {
                const m = a.href.match(new RegExp(`/place/${id}/([a-z]+)`))
                if (m) names.add(m[1] === 'review' ? 'review' : m[1])
              }
              names.add('home')
              return [...names]
            }, hit.gdid),
            sleep(6000, signal).then(() => ['home'], () => ['home']),
          ])
          : ['home']
        const order = shuffle(rng, tabsPresent.filter((t) => t !== 'home'))
        const visit = ['home', ...order.slice(0, between(rng, 1, 4))]
        const tabsVisited = []
        const tabsMissing = []
        for (const tab of visit) {
          checkAbort(signal)
          if (tab === 'home') {
            tabsVisited.push(tab)
            await human.read(stayMin, stayMax)
            continue
          }
          const sel =
            tab === 'review'
              ? `a[href*="/place/${hit.gdid}/review"]`
              : `a[href*="/place/${hit.gdid}/${tab}"]`
          if (!(await human.click(sel))) {
            tabsMissing.push(tab)
            await sleep(between(rng, 800, 1500), signal)
            continue
          }
          tabsVisited.push(tab)
          await human.read(stayMin, stayMax)
        }
        actions.push({
          do: 'place', gdid: hit.gdid, target: missed.includes(hit.gdid), ui: 'mobile',
          entry: home, tabsPresent, tabsVisited, tabsMissing,
          call: taps.called, way: taps.way, query,
          rank: rankInfo.rank, listed: rankInfo.listed, page: rankInfo.page, pageSize: rankInfo.pageSize,
          ad: rankInfo.ad, adCount: rankInfo.adCount,
        })
        if (missed.includes(hit.gdid)) {
          targetsHit.push(hit.gdid)
          missed.splice(missed.indexOf(hit.gdid), 1)
        }
      } else {
        const hunted = await human.search('naver', query, { mobile: false, note: noteNet })
        if (!hunted) {
          huntFails++
          if (huntFails >= 5) break
          await sleep(between(rng, 1200, 2500), signal)
          continue
        }
        huntFails = 0
        await page.waitForSelector('#place-main-section-root, a[href*="map.naver.com/p/entry/place"]', {
          timeout: 15000,
        }).catch(() => {})
        actions.push({ do: 'search', engine: 'naver', ui: 'pc', query, placeHunt: true })
        const collectPc = () => page.$$eval(
          '#place-main-section-root a[data-nlog-params], a[href*="map.naver.com/p/entry/place/"], a[href*="place.naver.com/place/"]',
          (as) => {
            const out = []
            const seen = new Set()
            for (const a of as) {
              const href = a.href || ''
              let gdid = ''
              let ad = /ader\.naver|adcr\.naver|ad\.naver|n_media=|n_ad=|gclid=/i.test(href)
              try {
                const nlog = JSON.parse(a.getAttribute('data-nlog-params') || '{}')
                gdid = String(nlog.gdid || '')
                if (/ad|power|sponsor/i.test(String(nlog.area || nlog.rank || ''))) ad = true
              } catch { /* */ }
              if (!gdid) {
                const m = href.match(/place\/(\d+)/)
                gdid = m ? m[1] : ''
              }
              const area = a.getAttribute('data-nlog-area') || ''
              if (/ad|power|sponsor|광고/i.test(area)) ad = true
              if (!gdid || seen.has(gdid)) continue
              seen.add(gdid)
              out.push({ gdid, href, ad: !!ad })
            }
            return out
          },
        ).catch(() => [])
        const pickHit = (p) => p.find((f) => missed.includes(f.gdid) && !f.ad) || null
        note(`목록 헌트 · ${query} · 목표 ${missed.join(',')}`, false)
        const { hit, pool } = await huntListForHit(human, page, collectPc, pickHit, rng, signal, hardStop, { note, missed })
        const pageHint = await listPageHint(page)
        if (!hit) {
          const org = pool.filter((h) => !h.ad).length
          const adCount = pool.filter((h) => h.ad).length
          const missPage = pageHint || (org ? Math.ceil(org / PLACE_LIST_PAGE) : 0)
          const why = describeTargetInPool(pool, missed)
          actions.push({ do: 'huntMiss', ui: 'pc', query, listed: org, page: missPage, adCount, targetStatus: why })
          note(
            `플레이스 발견못함 · 일반 ${org}` + (missPage ? ` · ~${missPage}p` : '') +
              ` · 광고 ${adCount} · ${why} · ${query}`,
            false,
          )
          continue
        }
        const rankInfo = placeRankInfo(pool, hit.gdid, pageHint)
        if (hardStop - Date.now() < 90_000) hardStop = Date.now() + 120_000
        note(`목표 발견 · ${hit.gdid} · ${formatPlaceRankNote(rankInfo)} · ${query}`, false)
        note(`목록 클릭 시도 · ${hit.gdid} · ${hit.ad ? '광고카드' : '일반'}`, false)
        if (!(await clickPlaceFromList(human, page, hit.gdid, note))) {
          huntFails++
          note(`목록 클릭 실패 누적 · ${huntFails}/5 · ${hit.gdid}`, true)
          if (huntFails >= 5) break
          await sleep(between(rng, 1200, 2500), signal)
          continue
        }
        note(`목록 클릭 성공 · ${hit.gdid} · ${page.url().slice(0, 80)}`, false)
        await dismissPlacePopups(page)
        const entryUrl = page.url()
        await human.think(1200, 2800)
        const tabsPresent = await page.$$eval('a[href*="placePath"], a[role="tab"], a._tab-menu', (as) => {
          const names = new Set(['home'])
          for (const a of as) {
            const href = a.getAttribute('href') || ''
            const area = a.getAttribute('data-nlog-area') || ''
            if (/review/i.test(href + area)) names.add('review')
            if (/photo/i.test(href + area)) names.add('photo')
            if (/information|info/i.test(href + area)) names.add('information')
            if (/feed/i.test(href + area)) names.add('feed')
            if (/ticket/i.test(href + area)) names.add('ticket')
          }
          return [...names]
        })
        const order = shuffle(rng, tabsPresent.filter((t) => t !== 'home'))
        const visit = ['home', ...order.slice(0, between(rng, 1, 4))]
        const tabsVisited = []
        const tabsMissing = []
        for (const tab of visit) {
          checkAbort(signal)
          if (tab === 'home') {
            tabsVisited.push(tab)
            await human.read(stayMin, stayMax)
            continue
          }
          const sel = `a[data-nlog-area*="${tab}"], a[href*="${tab}"]`
          const clicked = await human.click(sel)
          if (!clicked) {
            tabsMissing.push(tab)
            continue
          }
          tabsVisited.push(tab)
          await human.read(stayMin, stayMax)
        }
        actions.push({
          do: 'place', gdid: hit.gdid, target: true, ui: 'pc',
          entry: entryUrl, tabsPresent, tabsVisited, tabsMissing, query,
          rank: rankInfo.rank, listed: rankInfo.listed, page: rankInfo.page, pageSize: rankInfo.pageSize,
          ad: rankInfo.ad, adCount: rankInfo.adCount,
        })
        targetsHit.push(hit.gdid)
        missed.splice(missed.indexOf(hit.gdid), 1)
      }
    }

    const ab = routes.aborted
    note(
      `차단 집계 · tracker ${ab.tracker}` +
        (allowImages ? '' : ` · css ${ab.stylesheet} · img ${ab.image} · font ${ab.font} · media ${ab.media}`),
      false,
    )
    const cn = routes.cacheNote()
    trafficSnap = traffic.snapshot()
    note(
      `트래픽 · proxy ${fmtMB(trafficSnap.proxyBytes)} · direct ${fmtMB(trafficSnap.directBytes)} · cache ${fmtMB(trafficSnap.cacheBytes)} (hit ${cn.cacheHits}/peer ${cn.cachePeers}/net ${cn.cacheNetwork}) · mem ${cn.mem} · disk ${cn.diskFiles}`,
      false,
    )
    await traffic.detach()
    await page.close().catch(() => {})
    if (netFails > 0) note(`연결 실패 ${netFails}회 · 프록시 ${usingProxy}`, netFails >= 3)
  } catch (e) {
    aborted = e?.name === 'AbortError' || signal?.aborted
    lastResult = aborted ? 'stopped' : 'failed'
    trafficSnap = traffic.snapshot()
    if (trafficSnap?.proxyBytes || trafficSnap?.cacheBytes || trafficSnap?.directBytes) {
      note(`트래픽 · proxy ${fmtMB(trafficSnap.proxyBytes)} · direct ${fmtMB(trafficSnap.directBytes)} · cache ${fmtMB(trafficSnap.cacheBytes)}`, false)
    }
    if (aborted) {
      note(`쿠키 쌓기 중지 · 연결실패 ${netFails}회 · 프록시 ${usingProxy}`, false)
    }
    // 실패 메시지는 Go noted()가 한 번만 남김 (중복 로그 방지)
    await traffic.detach()
    await page.close().catch(() => {})
    if (weStarted) await api.stop({ profile }).catch(() => {})
    if (aborted) throw e
    throw e
  }

  if (weStarted) {
    await api.stop({ profile }).catch(() => {})
  }

  // success only: wipe cookies/storage + new fingerprint
  if (lastResult === 'done') {
    try {
      const dir = dirOf(profile)
      wipeBrowserData(dir)
      const settings = readSettings(dir)
      await regenPersona(dir, key, settings)
      settings.warm = {
        ...(settings.warm || {}),
        resetAt: Math.floor(Date.now() / 1000),
        reset: 'clean+persona+ip',
      }
      writeSettings(dir, settings)
      note('클린 + 지문 재생성 완료', false)
    } catch (e) {
      lastResult = 'resetFailed'
      actions.push({ do: 'reset', error: String(e?.message || e) })
      note(`클린/지문 실패: ${e?.message || e}`, true)
    }
  }

  const endedAt = new Date().toISOString()
  const seconds = Math.max(1, Math.round((Date.now() - Date.parse(startedAt)) / 1000))
  const targetsMissed = targets.filter((t) => !targetsHit.includes(t))
  try {
    const dir = entry?.dir || dirOf(profile)
    const settings = readSettings(dir)
    settings.warm = {
      ...(settings.warm || {}),
      seconds,
      visits: actions.length,
      targetsHit: targetsHit.length,
      lastAt: Math.floor(Date.now() / 1000),
      lastResult,
    }
    writeSettings(dir, settings)
  } catch { /* best-effort */ }

  return {
    profile,
    region: region.name,
    device,
    ui,
    startedAt,
    endedAt,
    seconds,
    seed,
    lastResult,
    actions,
    targetsHit,
    targetsMissed,
    traffic: trafficSnap || traffic.snapshot(),
  }
}
