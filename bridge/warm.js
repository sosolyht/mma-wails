// Cookie-bot: wander → hunt gdid → stop. Wipe+persona every 6 uses.
import { randomInt } from 'node:crypto'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  defaultKernelVersion,
  fetchRealDevice,
  generatePersona,
  readPersona,
  writePersona,
} from 'anti-detect-browser'
import { dirOf, entryOf, openElsewhere, proxyOf, readSettings, writeSettings } from './files.js'
import {
  between,
  checkAbort,
  createHuman,
  isAdHref,
  isBadPage,
  isJunkHref,
  isLoginHref,
  mulberry32,
  pageLooksBlocked,
  pick,
  searchState,
  shuffle,
  sleep,
} from './humanize.js'
import { randomKeywords } from './keywords.js'
import { huntQuery, keywordSuffixes } from './suffixes.js'
import { attachTrafficMeter, fmtMB, installNetErrorLog, isNetFail, netCode, proxyHost, siteOf } from './net-diag.js'
import { openUrl } from './open-url.js'
import { osClickHandle } from './os-click.js'
import { findElement, readPage } from './page-read.js'
import { describePersona, personaKeyword, personaStay, rollPersona } from './persona.js'
import { coordsOf, geoNear } from './proxy-probe.js'
import { browseMobileTab } from './place-browse.js'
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

export const MAX_USES = 6

function warmUses(warm) {
  return Number.isInteger(warm?.uses) ? warm.uses : 0
}

export async function finishWarmSession({
  lastResult,
  warm = {},
  browserOpen = false,
  now = Math.floor(Date.now() / 1000),
  wipe,
  regen,
  note,
}) {
  const next = { ...warm, uses: warmUses(warm), lastResult }
  const out = { lastResult, use: next.uses, retired: false, warm: next }
  if (lastResult !== 'done' && lastResult !== 'skipped') return out

  next.uses += 1
  out.use = next.uses
  if (next.uses < MAX_USES) {
    note?.(`정리 · 브라우저 데이터 유지 (${next.uses}/${MAX_USES})`, false)
    return out
  }
  if (browserOpen) {
    note?.('정리 · 브라우저가 열려 있어 초기화를 미룸', false)
    return out
  }
  try {
    await wipe()
    await regen()
    next.uses = 0
    next.reset = 'retired'
    next.resetAt = now
    out.retired = true
    note?.('정리 · 수명 종료 · 쿠키 삭제, 지문 재생성 완료', false)
  } catch (e) {
    next.lastResult = 'resetFailed'
    out.lastResult = 'resetFailed'
    note?.(`정리 · 지문 재생성 실패 (${e?.message || e})`, true)
  }
  return out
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
  return readPage(page, () => [...document.querySelectorAll('a[href^="http"]')]
    .map((a) => a.href).filter((h) => h && h.startsWith('http'))).catch(() => [])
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
      await openUrl(page, url, timeout)
      const landed = page.url()
      const blocked = await pageLooksBlocked(page)
      if (isBadPage(landed) || blocked) {
        note?.(`연결 · ${siteOf(url)} 접속 실패 (${/chrome-error/i.test(landed) ? '오류 페이지' : blocked ? '접속 불가' : siteOf(landed)})`)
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
        note?.(`연결 · ${siteOf(url)} 접속 실패 (${netCode(e)})`)
        return false
      }
      throw e
    }
  }
  note?.(`연결 · ${siteOf(url)} 접속 실패 (이동 중단)`)
  return false
}

// Naver Place "내 위치 확인" 팝업은 Chromium 권한 UI — 클릭 불가, grant으로 처리.
// 좌표 없이 권한만 주면 m.place 목록이 한동안 빈 목록으로 보인다.
export async function allowLocation(context, geo, rng) {
  const pos = geoNear(geo, rng) || geoNear(await coordsOf(geo?.ip), rng)
  if (!pos) return false
  const set = await context.setGeolocation(pos).then(() => true, () => false)
  if (!set) return false
  await context.grantPermissions(['geolocation']).catch(() => {})
  for (const origin of [
    'https://m.place.naver.com',
    'https://map.naver.com',
    'https://pcmap.place.naver.com',
    'https://www.naver.com',
  ]) {
    await context.grantPermissions(['geolocation'], { origin }).catch(() => {})
  }
  return true
}

async function pageResponds(page, signal, ms = 4000) {
  return Promise.race([
    readPage(page, () => true).then(() => true, () => false),
    sleep(ms, signal).then(() => false, () => false),
  ])
}

/** 앱 선택 취소 뒤 CDP가 멈추면 뒤로 가서 세션 제한까지 기다리지 않게 한다. */
async function recoverStuckPage(page, note, signal) {
  if (await pageResponds(page, signal)) return true
  note?.(`연결 · ${siteOf(page.url())} 응답 없음`, true)
  const restored = await Promise.race([
    page.goBack({ waitUntil: 'domcontentloaded', timeout: 8000 }).then(() => true, () => false),
    sleep(9000, signal).then(() => false, () => false),
  ])
  return restored && pageResponds(page, signal)
}

export function placeVisitList(rng, tabsPresent, persona) {
  const others = shuffle(rng, tabsPresent.filter((t) => t !== 'home'))
  const rank = (t) => {
    const i = persona.tabs.indexOf(t)
    return (i < 0 ? persona.tabs.length : i) + rng() * 2.5
  }
  const ordered = others.map((t) => [t, rank(t)]).sort((a, b) => a[1] - b[1]).map(([t]) => t)
  const visit = ['home', ...ordered.slice(0, between(rng, ...persona.tabCount))]
  if (visit.length > 2 && rng() < persona.revisitRate) visit.push(pick(rng, visit.slice(1, -1)))
  return visit
}

/** 방문이 끝나면 그 자리에서 끄거나, 뒤로가기를 여러 번 눌러 나간다. */
export async function leavePlace(human, rng, signal, actions, note) {
  if (rng() < 0.42) return 'stay'
  const page = human.page
  const want = between(rng, 2, 5)
  let backs = 0
  for (let i = 0; i < want; i++) {
    checkAbort(signal)
    const before = page.url()
    await human.think(400, 1400)
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
    await sleep(between(rng, 350, 1100), signal)
    if (!page.url() || page.url() === before) break
    if (isBadPage(page.url()) || isLoginHref(page.url())) {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {})
      break
    }
    backs += 1
  }
  if (backs) {
    actions?.push({ do: 'leave', kind: 'back', backs, url: page.url() })
    note?.(`방문 · 뒤로 ${backs}번`, false)
  }
  return backs ? 'back' : 'stay'
}

async function fidgetOnPlace(human, rng, gdid, actions, note) {
  const page = human.page
  const onPlace = () => (page.url() || '').includes(String(gdid))
  const roll = rng()
  let kind = ''
  if (roll < human.persona.reloadRate) kind = await human.reload()
  else if (roll < human.persona.reloadRate + human.persona.historyRate) kind = await human.backAndForth()
  if (!kind) return true
  actions.push({ do: 'nav', kind, url: page.url() })
  note?.(`방문 · ${kind === 'reload' ? '새로고침' : '뒤로 갔다가 앞으로'}`, false)
  if (!onPlace()) await human.forward()
  return onPlace()
}

async function fidgetOn(human, actions, note) {
  const kind = await human.fidget()
  if (!kind) return
  actions.push({ do: 'nav', kind, url: human.page.url() })
  note?.(`둘러보기 · ${kind === 'reload' ? '새로고침' : '뒤로 갔다가 앞으로'}`, false)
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

/** 둘러보기: 페이지 안 링크 실클릭. */
async function openHref(human, href, visited, actions, rng, stayMin, stayMax, note) {
  const page = human.page
  if (!href || visited.has(href) || isAdHref(href) || isJunkHref(href)) return false
  visited.add(href)
  const before = page.url()
  const el = await findElement(page, (want) => {
    const as = [...document.querySelectorAll('a[href]')]
    return as.find((x) => x.href === want) || as.find((x) => {
      try {
        return decodeURIComponent(x.href) === decodeURIComponent(want)
      } catch {
        return false
      }
    }) || null
  }, href).catch(() => null)
  let ok = false
  if (el) {
    ok = await human.click(el, { waitForSelector: 5000 })
    await el.dispose().catch(() => {})
  }
  if (!ok) {
    note?.(`둘러보기 · ${siteOf(href)} 열기 실패`, false)
    return false
  }
  await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {})
  if (isBadPage(page.url()) || (await human.bailIfJunk())) {
    if (page.url() !== before) await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
    return false
  }
  actions.push({ do: 'open', kind: kindOf(href), url: href, via: 'click' })
  note?.(`둘러보기 · ${siteOf(page.url())} 읽기`, false)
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
  return findElement(page, (id) => {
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
    return hitEl
  }, String(gdid)).catch(() => null)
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
  const visible = await boundedCheck(readPage(page, () => {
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
    const tabs = await boundedCheck(readPage(page, (id) => {
      const names = new Set()
      for (const a of document.querySelectorAll('a[href*="/place/"]')) {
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
    note?.(`방문 · ${gdid} 링크를 찾지 못함`, true)
    return { ok: false, reason: 'link_missing' }
  }
  const href = (await el.getAttribute('href').catch(() => '')) || ''
  const safe = !/ader\.naver|adcr\.naver|clid=image|\/photo(?:\?|$|\/)/i.test(href)
  if (!safe) {
    await el.dispose().catch(() => {})
    note?.(`방문 · ${gdid} 광고·사진 링크라 건너뜀`, true)
    return { ok: false, reason: 'link_rejected' }
  }
  let ok = false
  if (pid && !human.mobile) {
    ok = await osClickHandle(page, el, pid)
  }
  if (!ok) {
    try {
      ok = await human.click(el, { waitForSelector: 8000, timeoutMs: 30000 })
    } catch (error) {
      await el.dispose().catch(() => {})
      return checkFailure(error, 'click_failed')
    }
  }
  if (!ok && urlIsPlaceHome(page.url(), gdid)) ok = true
  const why = ok ? '' : await clickFailWhy(page, el)
  await el.dispose().catch(() => {})
  if (!ok) {
    note?.(`방문 · ${gdid} 클릭 실패 · ${why}`, true)
    return { ok: false, reason: 'click_failed' }
  }
  return verifyPlaceEntry(page, gdid)
}

async function clickFailWhy(page, el) {
  const box = await el.boundingBox().catch(() => null)
  if (!box || box.width < 2 || box.height < 2) return '링크 위치 없음'
  const vp = page.viewportSize() || { width: 360, height: 740 }
  const visible = Math.min(box.y + box.height, vp.height) - Math.max(box.y, 0)
  if (visible < 8) return '화면 밖'
  const hit = await readPage(page, (b) => {
    const x = Math.min(innerWidth - 2, Math.max(2, b.x + Math.min(24, b.width / 2)))
    const y = Math.min(innerHeight - 2, Math.max(2, b.y + b.height / 2))
    const n = document.elementFromPoint(x, y)
    return n ? (n.closest('a')?.getAttribute('href') || n.tagName) : ''
  }, box).catch(() => '')
  if (!hit) return '가려짐'
  return '탭 후 이동 없음'
}

/** 상세 진입 직후 배너·동의 닫기 (녹음: 나중에 할게요 / 30일 보지 않기). */
async function dismissPlacePopups(human, page, signal) {
  for (let i = 0; i < 3; i++) {
    const el = await findElement(page, () => {
      const wants = ['나중에 할게요', '30일동안 보지 않기', '30일 동안 보지 않기']
      for (const t of wants) {
        const el = [...document.querySelectorAll('a, button')].find((e) =>
          (e.textContent || '').replace(/\s+/g, '').includes(t.replace(/\s+/g, '')),
        )
        if (el) return el
      }
      return null
    }).catch(() => null)
    if (!el) break
    await human.click(el, { waitForSelector: 2000, noWaitAfter: true, timeoutMs: 4000 })
    await el.dispose().catch(() => {})
    await sleep(400, signal)
  }
}

/** 로딩 중 false empty 방지 — place 링크 또는 확정 빈문구만. */
function placeListEmpty(page) {
  return readPage(page, () => {
    const places = document.querySelectorAll(
      'a[href*="/place/"], a[href*="ader.naver"][href*="place"], li.UISbl',
    ).length
    if (places >= 2) return false
    const t = (document.body?.innerText || '').replace(/\s+/g, ' ')
    if (/로딩|불러오는|Loading/i.test(t) && places === 0) return false
    return /조건에 맞는 업체가 없습니다/.test(t)
  }).catch(() => false)
}

/** 'ok' | 'empty' — 빈문구가 몇 초 보였다가 목록이 뜨기도 해서 제한 시간까지 기다린다. */
export async function waitPlaceListReady(page, signal, timeoutMs = 12000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    checkAbort(signal)
    const ready = await readPage(page, () => /\/list/.test(location.pathname) && document.querySelectorAll(
      'a[href*="/place/"], a[href*="ader.naver"][href*="fu="], li.UISbl',
    ).length >= 2).catch(() => false)
    if (ready) return 'ok'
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
    const open = await readPage(page, () => {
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

async function clickMarkedList(human, page, note, signal, mode, path) {
  const el = path ? await page.locator(path).elementHandle({ timeout: 2500 }).catch(() => null) : null
  if (!el) return false
  await human.click(el, {
    waitForSelector: 6000,
    noWaitAfter: true,
    timeoutMs: 12000,
  })
  await el.dispose().catch(() => {})
  await sleep(400, signal)
  const ok = mode === 'expand'
    ? await waitPlaceExpanded(page, signal)
    : await waitPlaceListUrl(page, signal)
  if (!ok) return false
  await escapeAderOrError(page, note)
  return true
}

async function markPlaceListEntry(page, mode) {
  const meta = await readPage(page, (want) => {
    const cssPath = (el) => {
      const parts = []
      let node = el
      while (node && node.nodeType === 1) {
        let i = 1
        let sib = node.previousElementSibling
        while (sib) { i += 1; sib = sib.previousElementSibling }
        parts.unshift(node.tagName.toLowerCase() + ':nth-child(' + i + ')')
        node = node.parentElement
      }
      return parts.join('>')
    }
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
    if (want === 'expand') {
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
      if (!expand) return { path: '', kind: '' }
      const hit = expand.closest?.('a[href]') || expand
      if (!visible(hit)) return { path: '', kind: '' }
      return { path: cssPath(hit), kind: 'expand' }
    }
    const more =
      [...document.querySelectorAll('div.HhZL8 > a._rbL3, a._rbL3')].find((a) => visible(a) && listOk(a.href || '')) ||
      [...document.querySelectorAll('a[href]')].find((a) => {
        if (!visible(a) || !listOk(a.href || a.getAttribute('href') || '')) return false
        const t = (a.textContent || '').replace(/\s+/g, ' ').trim()
        return t === '더보기' || a.classList?.contains('_rbL3')
      }) ||
      [...document.querySelectorAll('a[href]')].find((a) => visible(a) && listOk(a.href || ''))
    if (!more) return { path: '', kind: '' }
    return { path: cssPath(more), kind: 'list' }
  }, mode).catch(() => null)
  if (!meta) return { kind: '', path: '' }
  return meta
}

/** ader·광고사진「더보기」·에러페이지면 즉시 뒤로. */
async function escapeAderOrError(page, note) {
  const u = page.url() || ''
  const bad =
    /ader\.naver|adcr\.naver|ad\.naver\.com/i.test(u) ||
    /chrome-error:\/\//i.test(u) ||
    (await readPage(page, () => /사이트에 연결할 수 없음|ERR_FAILED|ERR_BLOCKED|ERR_ABORTED/i.test(
      (document.body?.innerText || '').slice(0, 800),
    )).catch(() => false))
  if (!bad) return false
  note?.(`연결 · ${siteOf(u) || '오류 페이지'}에서 뒤로 이동`, true)
  await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
  if (/ader\.naver|chrome-error:/i.test(page.url() || '')) {
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
  }
  return true
}

/** 모바일: 검색 →「펼쳐서 더보기」→ 필터 없는 list 링크 실클릭. goto 없음. */
function searchWhere(page) {
  const s = searchState('naver', page.url())
  return [s.host, s.query && `"${s.query}"`, s.tab].filter(Boolean).join(' ')
}

async function openMobilePlaceList(human, page, query, note, signal) {
  const fail = (why) => {
    note?.(`목록 · ${query} · ${why} (${searchWhere(page)})`, false)
    return false
  }
  const enter = async () => {
    if ((await waitPlaceListReady(page, signal)) !== 'ok') return false
    await ensurePlaceListOpen(page, signal, true)
    note?.(`목록 · ${query} · 진입`, false)
    return true
  }
  note?.(`검색 · 네이버 · ${query}`, false)
  if (!(await human.search('naver', query, { mobile: true, note }))) {
    note?.(`검색 · ${query} 검색 실패 (${searchWhere(page)})`, false)
    return false
  }
  checkAbort(signal)
  await escapeAderOrError(page, note)

  if (onPlaceListUrl(page.url())) return (await enter()) || fail('빈 목록')

  let expanded = await markPlaceListEntry(page, 'expand')
  if (!expanded?.kind && !(await markPlaceListEntry(page, 'list'))?.kind) {
    note?.(`검색 · ${query} 홈에서 다시 검색 (${searchWhere(page)})`, false)
    if (!(await human.search('naver', query, { mobile: true, note, fromHome: true }))) {
      note?.(`검색 · ${query} 검색 실패 (${searchWhere(page)})`, false)
      return false
    }
    await escapeAderOrError(page, note)
    expanded = await markPlaceListEntry(page, 'expand')
  }
  if (expanded?.kind) {
    let ok = await clickMarkedList(human, page, note, signal, 'expand', expanded.path)
    if (!ok) {
      await sleep(400, signal)
      if (await waitPlaceExpanded(page, signal, 1200)) {
        ok = true
      } else {
        const again = await markPlaceListEntry(page, 'expand')
        if (again?.kind) {
          ok = await clickMarkedList(human, page, note, signal, 'expand', again.path)
        }
      }
    }
    if (!ok) return fail('펼쳐서 더보기 클릭 실패')
  }

  if (onPlaceListUrl(page.url())) return (await enter()) || fail('빈 목록')

  const listed = await markPlaceListEntry(page, 'list')
  if (!listed?.kind) return fail('더보기 링크 없음')
  if (!(await clickMarkedList(human, page, note, signal, 'list', listed.path))) return fail('더보기 클릭 실패')
  if (/[?&]filter/i.test(page.url() || '')) {
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
    return fail('필터 목록으로 이동해 돌아옴')
  }
  if (!/m\.place\.naver\.com\/.*list/i.test(page.url() || '')) return fail('진입 실패')
  return (await enter()) || fail('빈 목록')
}

/** 작업 탭 말고 새로 열린 탭은 닫고, 원래 탭으로 돌아간다. */
export function watchExtraTabs(context, page, note) {
  const drop = async (extra) => {
    if (!extra || extra === page || extra.isClosed?.()) return
    await extra.close().catch(() => {})
    if (!page.isClosed?.()) await page.bringToFront().catch(() => {})
    note?.('탭 · 새 탭을 닫고 원래 탭으로 돌아감', false)
  }
  for (const extra of context.pages()) {
    if (extra !== page) drop(extra)
  }
  const onPage = (extra) => { drop(extra) }
  context.on('page', onPage)
  return () => context.off('page', onPage)
}

async function placeListScrollTop(page) {
  return readPage(page, () => {
    const box = document.querySelector('#_list_scroll_container')
    if (box) return box.scrollTop
    return window.scrollY || document.documentElement.scrollTop || 0
  }).catch(() => 0)
}

export const HUNT_ORGANIC_LIMIT = 100

/** 광고를 뺀 업체가 100곳 안이고 목록이 아직 내려가면 계속 찾는다. 목록 끝에서 새 업체가 없으면 멈춘다. */
export function huntShouldContinue({ organic, limit = HUNT_ORGANIC_LIMIT, scrollMoved, grew, stagnant, round, atEnd }) {
  if (organic >= limit) return false
  if (grew) return true
  if (atEnd) return false
  if (scrollMoved) return true
  if (stagnant >= 4 && round >= 4) return false
  return true
}

async function placeListAtEnd(page) {
  return readPage(page, () => {
    const box = document.querySelector('#_list_scroll_container')
    if (box && box.scrollHeight > box.clientHeight + 8) {
      return box.scrollTop + box.clientHeight >= box.scrollHeight - 36
    }
    const root = document.scrollingElement || document.documentElement
    return root.scrollTop + window.innerHeight >= root.scrollHeight - 36
  }).catch(() => false)
}

/** 지도 화면이면「목록보기」를 눌러 목록을 연다. */
export async function ensurePlaceListOpen(page, signal, mobile) {
  checkAbort(signal)
  const box = await readPage(page, () => {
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
  const band = rng()
  const step = band < 0.25 ? between(rng, 220, 520)
    : band < 0.55 ? between(rng, 480, 980)
    : band < 0.82 ? between(rng, 860, 1500)
    : between(rng, 1300, 2100)
  const before = await placeListScrollTop(page)
  const box = await page
    .locator('#_list_scroll_container')
    .first()
    .boundingBox({ timeout: 2000 })
    .catch(() => null)
    || await page
      .locator('.ir3Ik, .place_business_list_wrapper, .copUI')
      .first()
      .boundingBox({ timeout: 2000 })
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
  if (mobile && (await placeListScrollTop(page)) <= before && box && !(await placeListAtEnd(page))) {
    const x = box.x + box.width / 2
    const y = box.y + Math.min(box.height * 0.72, box.height - 24)
    await touchSwipe(page, x, y, step, signal)
  }
  await sleep(between(rng, 180, 380), signal)
}

/** 목표 gdid가 풀에서 어떤 상태인지 (관측용). */
function describeTargetInPool(pool, missed) {
  const bits = []
  for (const id of missed || []) {
    const h = pool.find((x) => x.gdid === id)
    if (!h) bits.push(`${id} 없음`)
    else if (h.ad) bits.push(`${id} 광고만`)
    else {
      const org = pool.filter((x) => !x.ad)
      const rank = org.findIndex((x) => x.gdid === id) + 1
      bits.push(`${id} ${rank || '?'}위`)
    }
  }
  return bits.join(', ') || '목표 없음'
}

/** 같은 목록에서 스크롤·다음페이지로 일반 gdid를 찾을 때까지. */
async function huntListForHit(human, page, collect, pickHit, rng, signal, hardStop, { maxRounds = 80, note, missed = [] } = {}) {
  let pool = []
  let stagnant = 0
  let lastLog = 0
  for (let round = 0; round < maxRounds && Date.now() < hardStop; round++) {
    checkAbort(signal)
    if (human.mobile) {
      if (!onPlaceListUrl(page.url())) {
        await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
        if (!onPlaceListUrl(page.url())) {
          note?.('탐색 · 목록을 벗어나 중단', false)
          return { hit: null, pool }
        }
      }
      await ensurePlaceListOpen(page, signal, true)
    }
    if (await placeListEmpty(page)) {
      note?.(`탐색 · 빈 목록이라 중단`, false)
      return { hit: null, pool }
    }
    const before = pool.length
    const topBefore = await placeListScrollTop(page)
    pool = mergePlaceHits(pool, await collect())
    let hit = pickHit(pool)
    if (hit) return { hit, pool }
    let org = pool.filter((h) => !h.ad).length
    if (org >= HUNT_ORGANIC_LIMIT) break
    const scrolls = org < HUNT_ORGANIC_LIMIT ? between(rng, 2, 4) : between(rng, 1, 2)
    for (let s = 0; s < scrolls; s++) {
      await scrollPlaceListDown(page, rng, signal, human.mobile)
    }
    pool = mergePlaceHits(pool, await collect())
    hit = pickHit(pool)
    if (hit) return { hit, pool }
    org = pool.filter((h) => !h.ad).length
    if (org >= HUNT_ORGANIC_LIMIT) break
    if (round === 0 || round - lastLog >= 3) {
      lastLog = round
      note?.(`탐색 · 업체 ${org}곳 확인 · ${describeTargetInPool(pool, missed)}`, false)
    }
    const advanced = await advancePlaceList(page, human, rng, signal)
    if (await escapeAderOrError(page, note)) {
      stagnant++
      continue
    }
    pool = mergePlaceHits(pool, await collect())
    hit = pickHit(pool)
    if (hit) return { hit, pool }
    const topAfter = await placeListScrollTop(page)
    let grew = pool.length > before
    if (!grew) {
      await sleep(500, signal)
      pool = mergePlaceHits(pool, await collect())
      hit = pickHit(pool)
      if (hit) return { hit, pool }
      grew = pool.length > before
    }
    const atEnd = await placeListAtEnd(page)
    const scrollMoved = advanced || topAfter > topBefore + 8
    if (!grew && !scrollMoved) stagnant++
    else stagnant = 0
    org = pool.filter((h) => !h.ad).length
    if (atEnd && !grew) note?.(`탐색 · 목록 끝 · 업체 ${org}곳`, false)
    if (!huntShouldContinue({ organic: org, scrollMoved, grew, stagnant, round, atEnd })) break
  }
  return { hit: null, pool }
}

// m.place 목록: 제목 링크 우선. 같은 gdid가 광고+일반이면 일반 우선(위 광고에 가려 목표 miss 방지).
function collectMobilePlaceHits(page) {
  return readPage(page, () => {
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
  return rankInfo.rank > 0 ? `${rankInfo.rank}위 / ${rankInfo.listed}곳` : '순위 모름'
}

const TAB_NAMES = {
  home: '홈', review: '리뷰', photo: '사진', information: '정보', feed: '소식',
  location: '위치', around: '주변', ticket: '예약', menu: '메뉴', price: '가격',
}
const tabNames = (tabs) => tabs.map((t) => TAB_NAMES[t] || t).join(', ') || '없음'

const SKIP_REASONS = {
  timeout: '시간 초과', wrong_page: '다른 페이지', blocked: '접속 불가',
  detail_unverified: '상세 정보 확인 불가', load_failed: '페이지 로딩 실패',
  recovery_failed: '페이지 복구 실패', tabs_unverified: '탭 확인 불가',
  link_missing: '링크 없음', link_rejected: '광고·사진 링크', click_failed: '클릭 실패',
}

const ENGINE_NAMES = { naver: '네이버', google: '구글', youtube: '유튜브' }

/** URL·페이지네이션 UI에서 현재 페이지 번호(없으면 0). */
function listPageHint(page) {
  return readPage(page, () => {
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
  const before = await readPage(page, () => document.querySelectorAll('li.UISbl, a[href*="/place/"]').length).catch(() => 0)
  const el = await findElement(page, () => {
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
  if (el) {
    await human.click(el, { waitForSelector: 3000, noWaitAfter: true, timeoutMs: 8000 })
    await el.dispose().catch(() => {})
    await sleep(between(rng, 500, 900), signal)
    return true
  }
  for (let i = 0; i < between(rng, 2, 3); i++) {
    await scrollPlaceListDown(page, rng, signal, human.mobile)
  }
  const after = await readPage(page, () => document.querySelectorAll('li.UISbl, a[href*="/place/"]').length).catch(() => 0)
  return after > before
}

async function searchEngine(human, engine, query, actions, mobile, note) {
  const ok = await human.search(engine, query, { mobile, note })
  if (!ok) return false
  if (engine === 'google' && !/google\./i.test(human.page.url())) return false
  note?.(`둘러보기 · ${ENGINE_NAMES[engine] || engine} 검색 · ${query}`, false)
  actions.push({
    do: 'search',
    engine,
    query,
    ...(engine === 'naver' ? { ui: mobile ? 'mobile' : 'pc' } : {}),
    persona: human.persona.pace,
    situation: human.persona.situation,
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

function pickOpenHref(links, visited, rng, persona) {
  const all = usableLinks(links, visited)
  const places = all.filter(isPlaceHref)
  if (places.length && rng() < persona.placeRate) return pick(rng, places.slice(0, 12))
  const community = all.filter(isCommunityHref)
  if (community.length && rng() < persona.communityRate) return pick(rng, community.slice(0, 15))
  return all.length ? pick(rng, all.slice(0, 20)) : ''
}

// 둘러보기: 구글 ~40% · 네이버 ~60%. 유튜브·디시·펨코 클릭 OK(비네이버 트래픽은 직행).
async function wanderBout(human, rng, signal, actions, visited, stayMin, stayMax, mobile, note) {
  const page = human.page
  const persona = human.persona
  const query = personaKeyword(rng, persona, randomKeywords())
  const firstEngine = rng() < persona.googleRate ? 'google' : 'naver'
  let landed = await searchEngine(human, firstEngine, query, actions, mobile, note)
  if (!landed) {
    await sleep(between(rng, 2200, 5000), signal)
    const fallback = firstEngine === 'naver' ? 'google' : 'naver'
    landed = await searchEngine(human, fallback, query, actions, mobile, note)
  }
  if (!landed) {
    actions.push({ do: 'wanderSkip', reason: 'net', query })
    note?.(`둘러보기 · ${query} 검색 실패`)
    return
  }
  if (isBadPage(page.url()) || (await human.bailIfJunk())) {
    actions.push({ do: 'wanderSkip', reason: 'junk', url: page.url() })
    return
  }

  await fidgetOn(human, actions, note)
  if (isBadPage(page.url()) || (await human.bailIfJunk())) return
  const opens = between(rng, ...persona.opens)
  if (!opens) await human.read(stayMin, Math.max(stayMin, Math.round((stayMin + stayMax) / 2)))
  for (let i = 0; i < opens; i++) {
    checkAbort(signal)
    await human.scroll(between(rng, 1, 3))
    const href = pickOpenHref(await collectLinks(page), visited, rng, persona)
    if (!href) break
    const opened = await openHref(human, href, visited, actions, rng, stayMin, stayMax, note)
    if (isBadPage(page.url()) || (await human.bailIfJunk())) break
    if (opened) {
      await fidgetOn(human, actions, note)
      if (isBadPage(page.url()) || (await human.bailIfJunk())) break
    }
    if (rng() < persona.backRate) {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {})
      await human.think(400, 1400)
      if (opened && rng() < persona.forwardRate && (await human.forward())) {
        actions.push({ do: 'nav', kind: 'forward', url: page.url() })
        note?.('둘러보기 · 앞으로', false)
        await human.read(stayMin, Math.max(stayMin, Math.round((stayMin + stayMax) / 2)))
        if (isBadPage(page.url()) || (await human.bailIfJunk())) break
      }
    }
  }
  if (rng() < persona.researchRate) {
    const again = personaKeyword(rng, persona, randomKeywords())
    if (again !== query) {
      const engine = /google\./i.test(page.url()) ? 'google' : 'naver'
      if (await searchEngine(human, engine, again, actions, mobile, note)) {
        const href = pickOpenHref(await collectLinks(page), visited, rng, persona)
        if (href && rng() < 0.7) await openHref(human, href, visited, actions, rng, stayMin, stayMax, note)
      }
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
  const targets = (region.targetGdids || []).map(String)

  const seed = randomInt(0, 2 ** 32)
  const rng = mulberry32(seed)
  const behavior = rollPersona(rng)
  const [stayMin, stayMax] = personaStay(behavior, warm.stayMin || 12, warm.stayMax || 55)
  const totalMs = between(rng, minutesMin, minutesMax) * 60 * 1000
  // 목표가 있으면 헌트 최소 시간을 빼 두고 둘러보기. 시계가 목표 진입 전에 끝나지 않게.
  const HUNT_MIN_MS = 150_000
  const HUNT_RATIO_MIN = 0.35
  let wanderMs = Math.floor(totalMs * wanderRatio)
  if (targets.length) {
    const huntNeed = Math.max(HUNT_MIN_MS, Math.floor(totalMs * HUNT_RATIO_MIN))
    wanderMs = Math.floor(Math.min(wanderMs, Math.max(0, totalMs - huntNeed)) * behavior.wanderMul)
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
    `시작 · ${ui === 'mobile' ? '모바일' : 'PC'} · 목표 ${targets.length}개 · 약 ${Math.round(totalMs / 60000)}분` +
      (targets.length ? ` (둘러보기 ${Math.round(wanderMs / 1000)}초, 탐색 ${Math.round((totalMs - wanderMs) / 1000)}초)` : ''),
    false,
  )
  note(`성격 · ${describePersona(behavior)}`, false)

  const context = session.result.context
  const checked = session.checking
    ? await Promise.race([session.checking, sleep(15000, signal).then(() => null)])
    : null
  const saved = entry ? readSettings(entry.dir).geo : null
  const geo = checked ? (checked.ok ? checked : null) : (saved?.host?.endsWith(usingProxy) ? saved : null)
  if (!(await allowLocation(context, geo, rng))) note('연결 · 위치 좌표를 찾지 못해 위치 권한 없이 진행', false)
  // 기존 탭 재사용 — 새 탭으로 시작하지 않음
  const page = context.pages()[0] || (await context.newPage())
  watchExtraTabs(context, page, note)
  const traffic = await attachTrafficMeter(page)
  // createCursor는 첫 goto 전에
  const human = await createHuman(page, rng, signal, { mobile: ui === 'mobile', persona: behavior })

  let lastResult = 'done'
  let aborted = false
  let netSkips = 0
  let netFails = 0
  let netLogged = 0
  let trafficSnap = null
  // 연결 실패만 센다. 헌트 진행·클릭 실패는 그대로 남기고 횟수에 넣지 않는다.
  const noteNet = (msg, fail) => {
    const text = String(msg || '')
    if (!/^연결 · .* 접속 실패/.test(text)) {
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
  installNetErrorLog(page, noteNet)
  try {
    if (!(await gotoSafe(page, ui === 'mobile' ? 'https://m.naver.com/' : 'https://www.naver.com/', 25000, noteNet))) {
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
    const skipPlace = (gdid, stage, reason) => {
      checkAbort(signal)
      lastResult = 'skipped'
      actions.push({
        do: 'placeSkip', gdid, ui, stage, reason, counted_as_visit: false,
      })
      note(`방문 · ${gdid} 중단 (${SKIP_REASONS[reason] || reason})`, false)
    }
    let huntFails = 0
    const usedQueries = new Set()
    if (targets.length && missed.length) {
      const left = hardStop - Date.now()
      const need = Math.max(HUNT_MIN_MS, 90_000)
      if (left < need) {
        hardStop = Date.now() + need
      }
      note(`탐색 · 시작 · 목표 ${missed.join(', ')} · ${Math.round(Math.max(0, hardStop - Date.now()) / 1000)}초`, false)
    }
    // 목표 gdid 일반 카드만 진입. 목표 없으면 헌트 스킵(다른 업체 랜덤 진입 금지).
    while (Date.now() < hardStop && missed.length > 0) {
      checkAbort(signal)
      let query = huntQuery(pick(rng, huntKeywords), keywordSuffixes(), rng)
      for (let n = 0; n < 8 && usedQueries.has(query); n++) {
        query = huntQuery(pick(rng, huntKeywords), keywordSuffixes(), rng)
      }
      usedQueries.add(query)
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
          note(`목록 · ${query} · 빈 목록`, false)
          await sleep(between(rng, 400, 800), signal)
          continue
        }
        // 목표가 있으면 목표 일반만. 없으면 아무 일반도 안 들어감(다른 업체 진입 금지).
        const pickHit = (p) => p.find((f) => missed.includes(f.gdid) && !f.ad) || null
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
          note(`탐색 · ${query} · 목표 못 찾음 (업체 ${org}곳 확인, ${why})`, false)
          await sleep(between(rng, 1500, 2800), signal)
          continue
        }
        const rankInfo = placeRankInfo(pool, hit.gdid, pageHint)
        // 이미 목록에서 집었으면 시계와 무관하게 이번 진입은 끝까지
        if (hardStop - Date.now() < 90_000) hardStop = Date.now() + 120_000
        note(`탐색 · ${hit.gdid} 발견 · ${formatPlaceRankNote(rankInfo)} · ${query}`, false)
        const entry = await clickPlaceFromList(human, page, hit.gdid, note, session.result?.pid)
        if (!entry.ok) {
          skipPlace(hit.gdid, 'entry', entry.reason)
          break
        }
        await dismissPlacePopups(human, page, signal)
        const home = page.url()
        await human.think(800, 1800)
        const alive = await recoverStuckPage(page, note, signal)
        const recovered = await mobileTabsAfterRecovery(page, hit.gdid, alive)
        if (!recovered.ok) {
          skipPlace(hit.gdid, 'recovery', recovered.reason)
          break
        }
        const tabsPresent = recovered.tabs
        const visit = placeVisitList(rng, tabsPresent, human.persona)
        const tabsVisited = []
        const tabsMissing = []
        for (const tab of visit) {
          checkAbort(signal)
          if (tab !== 'home' && tab !== 'photo' && Date.now() >= hardStop) break
          const slots = visit.length - tabsVisited.length - tabsMissing.length
          const [lo, hi] = stayWindow(stayMin, stayMax, hardStop - Date.now(), slots)
          if (tab === 'home') {
            tabsVisited.push(tab)
            await browseMobileTab(human, rng, 'home', lo, hi, signal)
            if (!(await fidgetOnPlace(human, rng, hit.gdid, actions, note))) break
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
          await browseMobileTab(human, rng, tab, lo, hi, signal)
        }
        note(`방문 · ${hit.gdid} 완료 · ${tabNames(tabsVisited)}`, false)
        await leavePlace(human, rng, signal, actions, note)
        actions.push({
          do: 'place', gdid: hit.gdid, target: missed.includes(hit.gdid), ui: 'mobile',
          entry: home, tabsPresent, tabsVisited, tabsMissing,
          query,
          rank: rankInfo.rank, listed: rankInfo.listed, page: rankInfo.page, pageSize: rankInfo.pageSize,
          ad: rankInfo.ad, adCount: rankInfo.adCount,
        })
        if (missed.includes(hit.gdid)) {
          targetsHit.push(hit.gdid)
          missed.splice(missed.indexOf(hit.gdid), 1)
        }
      } else {
        note(`검색 · 네이버 · ${query}`, false)
        const hunted = await human.search('naver', query, { mobile: false, note: noteNet })
        if (!hunted) {
          note(`검색 · ${query} 검색 실패 (${searchWhere(page)})`, false)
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
        const collectPc = () => readPage(page, () => {
            const as = document.querySelectorAll('#place-main-section-root a[data-nlog-params], a[href*="map.naver.com/p/entry/place/"], a[href*="place.naver.com/place/"]')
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
        }).catch(() => [])
        const pickHit = (p) => p.find((f) => missed.includes(f.gdid) && !f.ad) || null
        const { hit, pool } = await huntListForHit(human, page, collectPc, pickHit, rng, signal, hardStop, { note, missed })
        const pageHint = await listPageHint(page)
        if (!hit) {
          const org = pool.filter((h) => !h.ad).length
          const adCount = pool.filter((h) => h.ad).length
          const missPage = pageHint || (org ? Math.ceil(org / PLACE_LIST_PAGE) : 0)
          const why = describeTargetInPool(pool, missed)
          actions.push({ do: 'huntMiss', ui: 'pc', query, listed: org, page: missPage, adCount, targetStatus: why })
          note(`탐색 · ${query} · 목표 못 찾음 (업체 ${org}곳 확인, ${why})`, false)
          continue
        }
        const rankInfo = placeRankInfo(pool, hit.gdid, pageHint)
        if (hardStop - Date.now() < 90_000) hardStop = Date.now() + 120_000
        note(`탐색 · ${hit.gdid} 발견 · ${formatPlaceRankNote(rankInfo)} · ${query}`, false)
        const entry = await clickPlaceFromList(human, page, hit.gdid, note, session.result?.pid)
        if (!entry.ok) {
          skipPlace(hit.gdid, 'entry', entry.reason)
          break
        }
        await dismissPlacePopups(human, page, signal)
        const entryUrl = page.url()
        await human.think(1200, 2800)
        const tabsPresent = await readPage(page, () => {
          const names = new Set(['home'])
          for (const a of document.querySelectorAll('a[href*="placePath"], a[role="tab"], a._tab-menu')) {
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
        const visit = placeVisitList(rng, tabsPresent, human.persona)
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
            if (!(await fidgetOnPlace(human, rng, hit.gdid, actions, note))) break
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
        note(`방문 · ${hit.gdid} 완료 · ${tabNames(tabsVisited)}`, false)
        await leavePlace(human, rng, signal, actions, note)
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

    trafficSnap = traffic.snapshot()
    note(`사용량 · ${fmtMB(trafficSnap.proxyBytes)}`, false)
    await traffic.detach()
    await page.close().catch(() => {})
    if (netFails > 0) note(`연결 · 접속 실패 ${netFails}회`, false)
  } catch (e) {
    aborted = e?.name === 'AbortError' || signal?.aborted
    lastResult = aborted ? 'stopped' : 'failed'
    trafficSnap = traffic.snapshot()
    if (trafficSnap?.proxyBytes || trafficSnap?.cacheBytes || trafficSnap?.directBytes) {
      note(`사용량 · ${fmtMB(trafficSnap.proxyBytes)}`, false)
    }
    if (aborted) {
      note('종료 · 중지됨', false)
    }
    // 실패 메시지는 Go noted()가 한 번만 남김 (중복 로그 방지)
    await traffic.detach()
    await page.close().catch(() => {})
    if (weStarted) await api.stop({ profile }).catch(() => {})
    if (aborted) throw e
    throw e
  }

  let stillOpen = !weStarted
  if (weStarted) {
    try {
      await api.stop({ profile })
    } catch {
      stillOpen = true
    }
  }
  if (openElsewhere(entry)) stillOpen = true

  const endedAt = new Date().toISOString()
  const seconds = Math.max(1, Math.round((Date.now() - Date.parse(startedAt)) / 1000))
  const targetsMissed = targets.filter((t) => !targetsHit.includes(t))
  let use = 0
  let retired = false
  try {
    const dir = entry?.dir || dirOf(profile)
    const settings = readSettings(dir)
    const finished = await finishWarmSession({
      lastResult,
      warm: settings.warm || {},
      browserOpen: stillOpen,
      wipe: () => wipeBrowserData(dir),
      regen: () => regenPersona(dir, key, settings),
      note,
    })
    lastResult = finished.lastResult
    use = finished.use
    retired = finished.retired
    settings.warm = {
      ...finished.warm,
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
    use,
    retired,
    actions,
    targetsHit,
    targetsMissed,
    traffic: trafficSnap || traffic.snapshot(),
  }
}
