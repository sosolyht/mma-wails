// Cookie-bot: wander → hunt gdid → stop → wipe storage → new persona.
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
import { blockAppLaunches, disarmAllAppHrefs, installAppShield, placeTapHandle } from './app-shield.js'
import { installWarmRoutes } from './warm-routes.js'
import { attachTrafficMeter, fmtMB, installNetErrorLog, isNetFail, netCode, proxyHost, siteOf } from './net-diag.js'
import { ensureRemoteAssetCache } from './asset-cache.js'
import { osClickHandle } from './os-click.js'
import { geoNear } from './proxy-probe.js'
import { touchSwipe, touchTap } from './touch.js'

const WIPE = new Set([
  'Cookies', 'Cookies-journal', 'Network', 'Local Storage', 'Session Storage',
  'IndexedDB', 'Service Worker', 'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache',
  'DawnWebGPUCache', 'History', 'History-journal', 'Login Data', 'Login Data-journal',
  'Web Data', 'Web Data-journal', 'Visited Links', 'Sessions', 'File System',
  'Service Worker', 'Site Characteristics Database', 'GCM Store',
])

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
async function allowLocation(context, geo, rng) {
  const pos = geoNear(geo, rng)
  if (pos) await context.setGeolocation(pos).catch(() => {})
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

/** 상세에서 전화·길찾기 실클릭. 앱 모달/네비 대기 없이 nlog 클릭만. */
async function mobilePlaceActions(human, page, rng, signal, note) {
  checkAbort(signal)
  await blockAppLaunches(page)
  await disarmAllAppHrefs(page)
  const before = page.url()
  const tapOpts = { waitForSelector: 4000, noWaitAfter: true, timeoutMs: 8000 }

  let called = false
  const callEl = await placeTapHandle(page, 'call')
  if (callEl) {
    await disarmAllAppHrefs(page)
    note?.('전화 탭 시도', false)
    called = await human.click(callEl, tapOpts)
    await callEl.dispose().catch(() => {})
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
  const wayEl = await placeTapHandle(page, 'way')
  if (wayEl) {
    await disarmAllAppHrefs(page)
    note?.('길찾기 탭 시도', false)
    way = await human.click(wayEl, tapOpts)
    await wayEl.dispose().catch(() => {})
  }
  await sleep(between(rng, 1200, 2200), signal)
  if (await escapeAderOrError(page, note)) {
    /* 복귀 */
  } else if (way && !/\/place\/\d+/i.test(page.url())) {
    await sleep(between(rng, 1500, 3000), signal)
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {})
  }
  const alive = await recoverStuckPage(page, note, signal)
  return { called, way, alive }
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
  const restored = await Promise.race([
    page.goBack({ waitUntil: 'domcontentloaded', timeout: 8000 }).then(() => true, () => false),
    sleep(9000, signal).then(() => false, () => false),
  ])
  return restored && pageResponds(page, signal)
}

function placeVisitList(rng, tabsPresent) {
  const others = shuffle(rng, tabsPresent.filter((t) => t !== 'home' && t !== 'photo'))
  const visit = ['home']
  if (tabsPresent.includes('photo')) visit.push('photo')
  const extra = tabsPresent.includes('photo') ? between(rng, 0, 3) : between(rng, 1, 4)
  visit.push(...others.slice(0, extra))
  return visit
}

function stayWindow(stayMin, stayMax, leftMs, slots) {
  const sec = Math.max(5, Math.min(stayMax, Math.floor(Math.max(0, leftMs) / Math.max(1, slots) / 1000)))
  return [Math.min(stayMin, sec), sec]
}

async function openPlaceTab(human, page, sel, signal) {
  if (await human.click(sel, { waitForSelector: 5000, noWaitAfter: true, timeoutMs: 8000 })) return true
  const handle = await page.locator(sel).first().elementHandle({ timeout: 2000 }).catch(() => null)
  if (!handle) return false
  const hit = await human.click(handle, { waitForSelector: 2000, noWaitAfter: true, timeoutMs: 4000 })
  await handle.dispose().catch(() => {})
  if (!hit) return false
  await sleep(800, signal)
  return true
}

/** 둘러보기: 페이지 안 링크 실클릭. 실패 시에만 goto 폴백. */
async function openHref(human, href, visited, actions, rng, stayMin, stayMax, note) {
  const page = human.page
  if (!href || visited.has(href) || isAdHref(href) || isJunkHref(href)) return false
  visited.add(href)
  const before = page.url()
  const handle = await page.evaluateHandle((want) => {
    const as = [...document.querySelectorAll('a[href]')]
    return as.find((x) => x.href === want) || as.find((x) => {
      try {
        return decodeURIComponent(x.href) === decodeURIComponent(want)
      } catch {
        return false
      }
    }) || null
  }, href).catch(() => null)
  const el = handle?.asElement?.()
  let ok = false
  if (el) {
    ok = await human.click(el, { waitForSelector: 5000 })
    await el.dispose().catch(() => {})
  } else {
    await handle?.dispose?.().catch(() => {})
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

// 목록 DOM에서 gdid 일반(비광고) 제목 링크. 광고·사진 클릭 안 함.
async function placeListLinkHandle(page, gdid) {
  const handle = await page.evaluateHandle((id) => {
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
    const anchors = [...document.querySelectorAll('a[href], a[data-nlog-params]')]
      .filter((a) => from(a) === id && !isAd(a) && !noise(a.href))
    const pick = anchors.find(isTitle) || anchors.find((a) => !a.classList?.contains('place_thumb')) || null
    if (!pick) return null
    const card = pick.closest('li.UISbl, li, article, [data-id], [class*="item"], [class*="Item"]') || pick.parentElement || pick
    const title =
      card.querySelector?.('a.XCvzh, a.nyHXH, a.place_bluelink, .nuCTT, [class*="TYaxT"]') ||
      pick
    const hitEl = title.closest?.('a[href]') || title
    if (noise(hitEl.href) || hitEl.classList?.contains('place_thumb')) return null
    hitEl.scrollIntoView({ block: 'center', inline: 'nearest' })
    return hitEl
  }, String(gdid)).catch(() => null)
  const el = handle?.asElement?.()
  if (!el) {
    await handle?.dispose?.().catch(() => {})
    return null
  }
  return el
}

function urlIsPlaceHome(url, gdid) {
  try {
    const { protocol, hostname, pathname } = new URL(url)
    const match = pathname.match(/\/place\/(\d+)(?:\/home)?\/?$/)
    return protocol === 'https:' && /(^|\.)naver\.com$/.test(hostname) && match?.[1] === String(gdid)
  } catch {
    return false
  }
}

async function boundedCheck(task) {
  let timer
  try {
    return await Promise.race([
      task,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), 6000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

function checkFailure(error, fallback) {
  const timedOut = error?.name === 'TimeoutError' || /timeout|timed out/i.test(error?.message || '')
  return { ok: false, reason: timedOut ? 'timeout' : fallback }
}

async function verifyDetail(page, gdid) {
  if (!urlIsPlaceHome(page.url(), gdid)) return { ok: false, reason: 'wrong_page' }
  if (await pageLooksBlocked(page)) return { ok: false, reason: 'blocked' }
  const visible = await boundedCheck(page.evaluate(() => {
    const shown = (selector) => [...document.querySelectorAll(selector)].some((el) => {
      if (el.closest?.('[aria-busy="true"], [aria-hidden="true"]')) return false
      const rect = el.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility === 'visible' &&
        Boolean(el.innerText?.trim())
    })
    // 모바일 업체명 h1은 main 밖 헤더에 있다
    return shown('h1, h2, [role="heading"], [itemprop="name"]') &&
      shown('address, [itemprop="address"], [itemprop="telephone"], a[href^="tel:"]')
  }))
  return visible && urlIsPlaceHome(page.url(), gdid)
    ? { ok: true }
    : { ok: false, reason: 'detail_unverified' }
}

export async function verifyPlaceEntry(page, gdid) {
  try {
    await page.waitForURL((url) => urlIsPlaceHome(url, gdid), { timeout: 20000 })
    await page.waitForLoadState('domcontentloaded', { timeout: 15000 })
    return await verifyDetail(page, gdid)
  } catch (error) {
    return checkFailure(error, 'load_failed')
  }
}

export async function mobileTabsAfterRecovery(page, gdid, alive) {
  if (!alive) return { ok: false, reason: 'recovery_failed' }
  try {
    const detail = await verifyDetail(page, gdid)
    if (!detail.ok) return detail
    const tabs = await boundedCheck(page.$$eval('a[href*="/place/"]', (as, id) => {
      const names = new Set()
      for (const a of as) {
        const m = a.pathname.match(/\/place\/(\d+)\/([a-z]+)\/?$/)
        if (m?.[1] === id) names.add(m[2])
      }
      return [...names]
    }, String(gdid)))
    if (!tabs?.includes('home') || !urlIsPlaceHome(page.url(), gdid)) {
      return { ok: false, reason: 'tabs_unverified' }
    }
    return { ok: true, tabs }
  } catch (error) {
    return checkFailure(error, 'tabs_unverified')
  }
}

/** 목록 카드 실클릭 → 상세. goto 금지. 목표 gdid 홈만 인정(/photo 거부). gdid 링크만 OS 마우스, 한 번에 하나. */
async function clickPlaceFromList(human, page, gdid, note, pid) {
  const el = await placeListLinkHandle(page, gdid)
  if (!el) {
    note?.(`목록 클릭 실패 · gdid ${gdid} 링크 없음`, true)
    return { ok: false, reason: 'link_missing' }
  }
  const safe = await el.evaluate((node) => {
    const href = node.href || node.getAttribute?.('href') || ''
    return !/ader\.naver|adcr\.naver|clid=image|\/photo(?:\?|$|\/)/i.test(href)
  }).catch(() => false)
  if (!safe) {
    await el.dispose().catch(() => {})
    note?.(`목록 클릭 실패 · gdid ${gdid} 광고/사진 링크`, true)
    return { ok: false, reason: 'link_rejected' }
  }
  let ok = false
  if (pid && !human.mobile) {
    ok = await osClickHandle(page, el, pid)
    if (ok) note?.(`목록 OS클릭 · gdid ${gdid}`, false)
  }
  if (!ok) {
    try {
      ok = await human.click(el, { waitForSelector: 8000 })
    } catch (error) {
      await el.dispose().catch(() => {})
      return checkFailure(error, 'click_failed')
    }
  }
  await el.dispose().catch(() => {})
  if (!ok) {
    note?.(`목록 클릭 실패 · gdid ${gdid}`, true)
    return { ok: false, reason: 'click_failed' }
  }
  return verifyPlaceEntry(page, gdid)
}

/** 상세 진입 직후 배너·동의 닫기 (녹음: 나중에 할게요 / 30일 보지 않기). */
async function dismissPlacePopups(human, page, signal) {
  for (let i = 0; i < 3; i++) {
    const handle = await page.evaluateHandle(() => {
      const wants = ['나중에 할게요', '30일동안 보지 않기', '30일 동안 보지 않기']
      for (const t of wants) {
        const el = [...document.querySelectorAll('a, button')].find((e) =>
          (e.textContent || '').replace(/\s+/g, '').includes(t.replace(/\s+/g, '')),
        )
        if (el) return el
      }
      return null
    }).catch(() => null)
    const el = handle?.asElement?.()
    if (!el) {
      await handle?.dispose?.().catch(() => {})
      break
    }
    await human.click(el, { waitForSelector: 2000, noWaitAfter: true, timeoutMs: 4000 })
    await el.dispose().catch(() => {})
    await sleep(400, signal)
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

async function clickMarkedList(human, page, note, signal, mode, pack) {
  const hit = pack
    ? await pack.evaluateHandle((p) => p?.hit || null).catch(() => null)
    : null
  const el = hit?.asElement?.()
  const box = el
    ? await el.evaluate((node) => {
      const r = node.getBoundingClientRect()
      return {
        tag: node.tagName,
        cls: String(node.className || '').slice(0, 40),
        w: Math.round(r.width),
        h: Math.round(r.height),
        text: (node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24),
      }
    }).catch(() => null)
    : null
  note?.(`목록 클릭 대상 · ${box ? `${box.tag}.${box.cls} ${box.w}x${box.h} ${box.text}` : '없음'}`, false)
  if (!el) {
    await hit?.dispose?.().catch(() => {})
    return false
  }
  const clicked = await human.click(el, {
    waitForSelector: 6000,
    noWaitAfter: true,
    timeoutMs: 12000,
  })
  await el.dispose().catch(() => {})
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
  const pack = await page.evaluateHandle((want) => {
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
      if (!expand) return { hit: null, kind: '', cands }
      const hit = expand.closest?.('a[href]') || expand
      if (!visible(hit)) return { hit: null, kind: '', cands, skip: brief(hit) }
      hit.scrollIntoView({ block: 'center', inline: 'nearest' })
      return { hit, kind: 'expand', pick: brief(hit), cands }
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
    if (!more) return { hit: null, kind: '', cands: listCands }
    more.scrollIntoView({ block: 'center', inline: 'nearest' })
    return { hit: more, kind: 'list', pick: brief(more), href: (more.href || '').slice(0, 90), cands: listCands }
  }, mode).catch(() => null)
  if (!pack) return { kind: '', cands: [], pack: null }
  const meta = await pack.evaluate((p) => ({
    kind: p?.kind || '',
    pick: p?.pick || '',
    cands: p?.cands || [],
    href: p?.href || '',
    skip: p?.skip,
  })).catch((e) => ({ kind: '', err: String(e?.message || e) }))
  return { ...meta, pack }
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
      await ensurePlaceListOpen(page, signal, true)
      note?.(`목록 클릭 진입 · already · ${query}`, false)
      return true
    }
  }

  const expanded = await markPlaceListEntry(page, 'expand')
  note?.(`펼침 후보 · ${(expanded?.cands || []).join(' | ') || '없음'}${expanded?.pick ? ` · 선택 ${expanded.pick}` : ''}`, false)
  if (expanded?.kind) {
    note?.(`펼쳐서 더보기 클릭 · ${query}`, false)
    let ok = await clickMarkedList(human, page, note, signal, 'expand', expanded.pack)
    await expanded.pack?.dispose?.().catch(() => {})
    if (!ok) {
      note?.(`펼쳐서 더보기 재시도 · ${query}`, false)
      await sleep(400, signal)
      if (await waitPlaceExpanded(page, signal, 1200)) {
        ok = true
      } else {
        const again = await markPlaceListEntry(page, 'expand')
        if (again?.kind) {
          ok = await clickMarkedList(human, page, note, signal, 'expand', again.pack)
        }
        await again?.pack?.dispose?.().catch(() => {})
      }
    }
    if (!ok) {
      note?.(`펼쳐서 더보기 클릭 실패 · ${query} · ${(page.url() || '').slice(0, 70)}`, false)
      return false
    }
    note?.(`펼침 후 URL · ${(page.url() || '').slice(0, 90)}`, false)
  } else {
    await expanded?.pack?.dispose?.().catch(() => {})
    note?.(`펼쳐서 더보기 없음 · ${query}`, false)
  }

  if (/m\.place\.naver\.com\/.*list/i.test(page.url() || '') && !/[?&]filter/i.test(page.url() || '')) {
    const ready = await waitPlaceListReady(page, signal)
    if (ready === 'ok') {
      await ensurePlaceListOpen(page, signal, true)
      note?.(`목록 클릭 진입 · expand · ${query}`, false)
      return true
    }
  }

  const listed = await markPlaceListEntry(page, 'list')
  note?.(`목록링크 후보 · ${(listed?.cands || []).join(' | ') || '없음'}${listed?.pick ? ` · 선택 ${listed.pick}` : ''}`, false)
  if (!listed?.kind) {
    await listed?.pack?.dispose?.().catch(() => {})
    note?.(`목록 링크 없음 · ${query} · ${(page.url() || '').slice(0, 70)}`, false)
    return false
  }
  const listedOk = await clickMarkedList(human, page, note, signal, 'list', listed.pack)
  await listed.pack?.dispose?.().catch(() => {})
  if (!listedOk) {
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
    await ensurePlaceListOpen(page, signal, true)
    note?.(`목록 클릭 진입 · list · ${query}`, false)
    return true
  }
  note?.(`목록 클릭 후 빈 · ${query} · ${(page.url() || '').slice(0, 70)}`, false)
  return false
}

async function placeListScrollTop(page) {
  return page.evaluate(() => document.querySelector('#_list_scroll_container')?.scrollTop ?? 0).catch(() => 0)
}

/** 지도 화면이면「목록보기」를 눌러 목록을 연다. */
export async function ensurePlaceListOpen(page, signal, mobile) {
  checkAbort(signal)
  const box = await page.evaluate(() => {
    const el = [...document.querySelectorAll('a, button')].find((n) => {
      const t = (n.textContent || '').replace(/\s+/g, ' ').trim()
      if (t !== '목록보기') return false
      const r = n.getBoundingClientRect()
      return r.width >= 8 && r.height >= 8
    })
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height }
  }).catch(() => null)
  if (!box) return false
  const x = box.x + box.w / 2
  const y = box.y + box.h / 2
  if (mobile) await touchTap(page, x, y, signal)
  else await page.mouse.click(x, y).catch(() => {})
  await sleep(500, signal)
  return true
}

/** m.place 목록은 body.prevent_scroll. 지도 위 스와이프는 목록을 못 내린다. */
async function scrollPlaceListDown(page, rng, signal, mobile) {
  if (mobile) await ensurePlaceListOpen(page, signal, true)
  const step = between(rng, 700, 1400)
  const before = await placeListScrollTop(page)
  const box = await page
    .locator('#_list_scroll_container')
    .first()
    .boundingBox()
    .catch(() => null)
    || await page
      .locator('.ir3Ik, .place_business_list_wrapper, .copUI')
      .first()
      .boundingBox()
      .catch(() => null)
  if (box) {
    const x = box.x + box.width / 2
    const y = box.y + Math.min(box.height * 0.72, box.height - 24)
    if (mobile) {
      const ok = await touchSwipe(page, x, y, step, signal)
      if (!ok) await touchSwipe(page, x, y, step, signal)
    } else {
      await page.mouse.move(x, y).catch(() => {})
      const wheeled = await Promise.race([
        page.mouse.wheel(0, step).then(() => true, () => false),
        sleep(2500, signal).then(() => false),
      ])
      if (!wheeled) {
        await Promise.race([
          page.mouse.wheel(0, step).catch(() => {}),
          sleep(2500, signal).then(() => {}),
        ])
      }
    }
  }
  if (mobile && (await placeListScrollTop(page)) <= before) {
    await page.evaluate((dy) => {
      const el = document.querySelector('#_list_scroll_container')
      if (el) el.scrollTop += dy
    }, step).catch(() => {})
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
    if (human.mobile) await ensurePlaceListOpen(page, signal, true)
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
      await scrollPlaceListDown(page, rng, signal, human.mobile)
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
  const handle = await page.evaluateHandle(() => {
    const next = document.querySelector(
      'a[rel="next"], .pagination a.next, .Pagination a.next, .Pager a.next, a.btn_next, button.btn_next',
    )
    if (next && !/이전|prev/i.test(`${next.getAttribute('aria-label') || ''} ${next.textContent || ''}`)) {
      return next
    }
    const cur = document.querySelector('[aria-current="page"], .pagination .active, .Pagination .active, .Pager .on')
    if (cur) {
      const n = parseInt(String(cur.textContent || '').replace(/\D/g, ''), 10)
      if (n > 0) {
        const links = [...document.querySelectorAll('.pagination a, .Pagination a, .Pager a, a[href*="page="]')]
        return links.find((a) => parseInt(String(a.textContent || '').replace(/\D/g, ''), 10) === n + 1) || null
      }
    }
    return null
  }).catch(() => null)
  const el = handle?.asElement?.()
  if (el) {
    await human.click(el, { waitForSelector: 3000, noWaitAfter: true, timeoutMs: 8000 })
    await el.dispose().catch(() => {})
    await sleep(between(rng, 500, 900), signal)
    return true
  }
  await handle?.dispose?.().catch(() => {})
  for (let i = 0; i < between(rng, 2, 3); i++) {
    await scrollPlaceListDown(page, rng, signal, human.mobile)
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
  const settings = entry ? readSettings(entry.dir) : {}
  await allowLocation(context, settings.geo, rng)
  // 기존 탭 재사용 — 새 탭으로 시작하지 않음
  const page = context.pages()[0] || (await context.newPage())
  const tether = /^https?:\/\/127\.0\.0\.1:/.test(session.proxy || proxyOf(entry) || '')
  if (!tether) await ensureRemoteAssetCache(note)
  const traffic = await attachTrafficMeter(page)
  const routeDebug = process.env.MMA_DEBUG_ROUTES === '1' && process.env.MMA_DATA_DIR ? [] : null
  const routes = await installWarmRoutes(page, {
    allowImages, traffic, viaProxy: tether,
    blockedTypes: warm.blockedTypes ?? process.env.MMA_BLOCKED_TYPES?.split(',').map((t) => t.trim()),
    debug: routeDebug ? (event) => {
      if (routeDebug.length < 200) routeDebug.push(event)
    } : undefined,
  })
  await blockAppLaunches(page)
  await installAppShield(page)
  installNetErrorLog(page, note, routes)
  if (!tether) note('정적 캐시 · 메모리공유·동시 fetch합치기', false)
  // createCursor는 첫 goto 전에
  const human = await createHuman(page, rng, signal, { mobile: ui === 'mobile' })
  note(`사람 성격 · ${human.persona.pace} · scroll ${human.persona.scrollStyle}`, false)

  let lastResult = 'done'
  let aborted = false
  let netSkips = 0
  let netFails = 0
  let netLogged = 0
  let trafficSnap = null
  // 연결 실패만 센다. 헌트 진행·클릭 실패는 그대로 남기고 횟수에 넣지 않는다.
  const noteNet = (msg, fail) => {
    const text = String(msg || '')
    if (!text.startsWith('연결 실패')) {
      note(text, !!fail)
      return
    }
    netFails++
    if (signal?.aborted) return
    if (netLogged < 8 || netFails % 25 === 0) {
      note(text, false)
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
      await wanderBout(human, rng, signal, actions, visited, stayMin, stayMax, ui === 'mobile', note)
      if (actions.at(-1)?.do === 'wanderSkip') {
        netSkips++
        if (netSkips >= 3) throw new Error(`프록시로 페이지를 열 수 없습니다 (연속 타임아웃 · ${usingProxy})`)
        await sleep(between(rng, 1500, 3500), signal)
        continue
      }
      if (actions.length > before) netSkips = 0
    }

    const missed = [...targets]
    const skipPlace = (gdid, stage, reason) => {
      checkAbort(signal)
      lastResult = 'skipped'
      actions.push({
        do: 'placeSkip', gdid, ui, stage, reason, counted_as_visit: false,
      })
      note(`플레이스 단계 중단 · ${gdid} · ${stage} · ${reason}`, false)
    }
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
        if (!(await openMobilePlaceList(human, page, query, note, signal))) {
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
        const entry = await clickPlaceFromList(human, page, hit.gdid, note, session.result?.pid)
        if (!entry.ok) {
          skipPlace(hit.gdid, 'entry', entry.reason)
          break
        }
        await dismissPlacePopups(human, page, signal)
        const home = page.url()
        await human.think(800, 1800)
        const taps = await mobilePlaceActions(human, page, rng, signal, note)
        actions.push({ do: 'placeTap', gdid: hit.gdid, call: taps.called, way: taps.way })
        note(`플레이스 탭: 전화 ${taps.called ? 'OK' : '없음'} · 길찾기 ${taps.way ? 'OK' : '없음'}`, false)
        const recovered = await mobileTabsAfterRecovery(page, hit.gdid, taps.alive)
        if (!recovered.ok) {
          skipPlace(hit.gdid, 'recovery', recovered.reason)
          break
        }
        const tabsPresent = recovered.tabs
        const visit = placeVisitList(rng, tabsPresent)
        const tabsVisited = []
        const tabsMissing = []
        for (const tab of visit) {
          checkAbort(signal)
          if (tab !== 'home' && tab !== 'photo' && Date.now() >= hardStop) break
          const slots = visit.length - tabsVisited.length - tabsMissing.length
          const [lo, hi] = stayWindow(stayMin, stayMax, hardStop - Date.now(), slots)
          if (tab === 'home') {
            tabsVisited.push(tab)
            await human.read(lo, hi)
            continue
          }
          const sel =
            tab === 'review'
              ? `a[href*="/place/${hit.gdid}/review"]`
              : `a[href*="/place/${hit.gdid}/${tab}"]`
          if (!(await openPlaceTab(human, page, sel, signal))) {
            tabsMissing.push(tab)
            await sleep(between(rng, 800, 1500), signal)
            continue
          }
          tabsVisited.push(tab)
          await human.read(lo, hi)
        }
        note(`플레이스 둘러보기 · ${tabsVisited.join(' · ') || '없음'}`, false)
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
        const hunted = await human.search('naver', query, { mobile: false, note })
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
        const entry = await clickPlaceFromList(human, page, hit.gdid, note, session.result?.pid)
        if (!entry.ok) {
          skipPlace(hit.gdid, 'entry', entry.reason)
          break
        }
        await dismissPlacePopups(human, page, signal)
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
        const visit = placeVisitList(rng, tabsPresent)
        const tabsVisited = []
        const tabsMissing = []
        for (const tab of visit) {
          checkAbort(signal)
          if (tab !== 'home' && tab !== 'photo' && Date.now() >= hardStop) break
          const slots = visit.length - tabsVisited.length - tabsMissing.length
          const [lo, hi] = stayWindow(stayMin, stayMax, hardStop - Date.now(), slots)
          if (tab === 'home') {
            tabsVisited.push(tab)
            await human.read(lo, hi)
            continue
          }
          const sel = `a[data-nlog-area*="${tab}"], a[href*="${tab}"]`
          if (!(await openPlaceTab(human, page, sel, signal))) {
            tabsMissing.push(tab)
            continue
          }
          tabsVisited.push(tab)
          await human.read(lo, hi)
        }
        note(`플레이스 둘러보기 · ${tabsVisited.join(' · ') || '없음'}`, false)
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

    const cn = routes.cacheNote()
    trafficSnap = traffic.snapshot()
    note(
      `트래픽 · proxy ${fmtMB(trafficSnap.proxyBytes)} · direct ${fmtMB(trafficSnap.directBytes)} · cache ${fmtMB(trafficSnap.cacheBytes)} (hit ${cn.cacheHits}/peer ${cn.cachePeers}/net ${cn.cacheNetwork}) · mem ${cn.mem} · disk ${cn.diskFiles}`,
      false,
    )
    await traffic.detach()
    await page.close().catch(() => {})
    if (netFails > 0) note(`연결 실패 ${netFails}회 · 프록시 ${usingProxy}`, false)
  } catch (e) {
    aborted = e?.name === 'AbortError' || signal?.aborted
    lastResult = aborted ? 'stopped' : 'failed'
    trafficSnap = traffic.snapshot()
    if (trafficSnap?.proxyBytes || trafficSnap?.cacheBytes || trafficSnap?.directBytes) {
      note(`트래픽 · proxy ${fmtMB(trafficSnap.proxyBytes)} · direct ${fmtMB(trafficSnap.directBytes)} · cache ${fmtMB(trafficSnap.cacheBytes)}`, false)
    }
    if (aborted) {
      note(`쿠키 쌓기 중지 · 프록시 ${usingProxy}`, false)
    }
    // 실패 메시지는 Go noted()가 한 번만 남김 (중복 로그 방지)
    await traffic.detach()
    await page.close().catch(() => {})
    if (weStarted) await api.stop({ profile }).catch(() => {})
    if (aborted) throw e
    throw e
  } finally {
    if (routeDebug) {
      try {
        writeFileSync(join(process.env.MMA_DATA_DIR, 'warm-routes.debug.json'), JSON.stringify(routeDebug))
      } catch { /* 진단 파일 쓰기 실패는 실행 결과와 무관하다. */ }
    }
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
      actionCount: actions.length,
      targetsHit: targetsHit.length,
      lastAt: Math.floor(Date.now() / 1000),
      lastResult,
    }
    delete settings.warm.visits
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
