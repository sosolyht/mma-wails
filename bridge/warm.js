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
import { dirOf, entryOf, readSettings, writeSettings } from './files.js'
import { RANDOM_KEYWORDS } from './keywords.js'

const WIPE = new Set([
  'Cookies', 'Cookies-journal', 'Network', 'Local Storage', 'Session Storage',
  'IndexedDB', 'Service Worker', 'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache',
  'DawnWebGPUCache', 'History', 'History-journal', 'Login Data', 'Login Data-journal',
  'Web Data', 'Web Data-journal', 'Visited Links', 'Sessions', 'File System',
  'Service Worker', 'Site Characteristics Database', 'GCM Store',
])

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortErr())
      return
    }
    const t = setTimeout(resolve, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(abortErr())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function abortErr() {
  const e = new Error('중지됨')
  e.name = 'AbortError'
  return e
}

function checkAbort(signal) {
  if (signal?.aborted) throw abortErr()
}

function mulberry32(a) {
  return function () {
    let t = (a += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)]
}

function shuffle(rng, arr) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function between(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1))
}

function regionKeywords(region) {
  return (region?.keywords || []).map(String).filter(Boolean)
}

async function humanType(page, selector, text, rng, signal) {
  checkAbort(signal)
  await page.click(selector, { timeout: 15000 }).catch(() => {})
  await page.fill(selector, '')
  for (let i = 0; i < text.length; i++) {
    checkAbort(signal)
    const ch = text[i]
    await page.type(selector, ch, { delay: between(rng, 120, 320) })
    if (/\s/.test(ch) || rng() < 0.08) {
      await sleep(between(rng, 200, 600), signal)
    }
  }
}

// Short flicks + occasional reverse + reading pauses (not one long dump).
async function humanScroll(page, rng, signal, bursts) {
  const n = bursts ?? between(rng, 3, 8)
  for (let i = 0; i < n; i++) {
    checkAbort(signal)
    const up = rng() < 0.18
    const delta = up ? -between(rng, 80, 240) : between(rng, 120, 480)
    await page.mouse.wheel(0, delta)
    await sleep(between(rng, 250, 900), signal)
    if (rng() < 0.22) await sleep(between(rng, 500, 1600), signal)
  }
}

async function readAWhile(page, rng, stayMin, stayMax, signal) {
  const ms = between(rng, stayMin, stayMax) * 1000
  const end = Date.now() + ms
  while (Date.now() < end) {
    checkAbort(signal)
    await humanScroll(page, rng, signal, between(rng, 1, 3))
    await sleep(between(rng, 700, 2200), signal)
  }
}

function isAdHref(href) {
  if (!href) return true
  return /nid\.naver\.com|adcr\.naver|googleadservices|doubleclick|gclid=|n_media=|n_ad=/.test(href)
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

async function gotoSafe(page, url, timeout = 30000) {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout })
    if (/chrome-error:\/\//.test(page.url())) return false
    return true
  } catch (e) {
    if (isNetFail(e)) return false
    throw e
  }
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

// tel:/launchApp은 외부 앱으로 나가므로 preventDefault 후 클릭만 (nlog·UI 반응용).
async function tapPlaceLink(page, selectors) {
  return page.evaluate((sels) => {
    for (const sel of sels) {
      const a = document.querySelector(sel)
      if (!a) continue
      a.addEventListener('click', (e) => e.preventDefault(), { capture: true, once: true })
      a.click()
      return sel
    }
    return ''
  }, selectors).catch(() => '')
}

// 모바일 플레이스: 전화 → ~10초 → 길찾기 (무조건).
async function mobilePlaceActions(page, rng, signal) {
  checkAbort(signal)
  const called = await tapPlaceLink(page, [
    'a[href^="tel:"]',
    'a[data-nlog-area*="call"]',
    'a[data-for-biz-catcher*="callSource"]',
  ])
  await sleep(between(rng, 8000, 13000), signal)
  const way = await tapPlaceLink(page, [
    'a[data-nlog-area="map_btp.way"]',
    'a[href*="launchApp/route"]',
    'a[href*="nmap.place.naver.com"]',
  ])
  return { called: !!called, way: !!way }
}

async function openHref(page, href, visited, actions, rng, stayMin, stayMax, signal) {
  if (!href || visited.has(href) || isAdHref(href)) return false
  visited.add(href)
  if (!(await gotoSafe(page, href))) return false
  actions.push({ do: 'open', kind: kindOf(href), url: href })
  await readAWhile(page, rng, stayMin, stayMax, signal)
  return true
}

async function searchGoogle(page, query, rng, signal, actions) {
  if (!(await gotoSafe(page, 'https://www.google.com/'))) return false
  await humanType(page, 'textarea[name="q"], input[name="q"]', query, rng, signal)
  await page.keyboard.press('Enter')
  await page.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {})
  actions.push({ do: 'search', engine: 'google', query })
  await humanScroll(page, rng, signal, between(rng, 2, 5))
  return true
}

async function searchNaver(page, query, rng, signal, actions, mobile) {
  if (mobile) {
    if (!(await gotoSafe(page, `https://m.search.naver.com/search.naver?where=m&query=${encodeURIComponent(query)}`))) {
      return false
    }
  } else {
    if (!(await gotoSafe(page, 'https://www.naver.com/'))) return false
    await humanType(page, '#query', query, rng, signal)
    await page.keyboard.press('Enter')
    await page.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {})
  }
  actions.push({ do: 'search', engine: 'naver', query, ui: mobile ? 'mobile' : 'pc' })
  await humanScroll(page, rng, signal, between(rng, 2, 6))
  return true
}

async function searchYoutube(page, query, rng, signal, actions) {
  if (!(await gotoSafe(page, 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query)))) {
    return []
  }
  actions.push({ do: 'search', engine: 'youtube', query })
  await humanScroll(page, rng, signal, between(rng, 2, 5))
  return (await collectLinks(page)).filter((h) => /youtube\.com\/watch/.test(h))
}

// One human-ish bout: search → scroll → open a few things → maybe switch site.
async function wanderBout(page, rng, signal, actions, visited, stayMin, stayMax, mobile) {
  const query = pick(rng, RANDOM_KEYWORDS)
  const roll = rng()
  let landed = false
  if (roll < 0.4) {
    landed = await searchGoogle(page, query, rng, signal, actions)
  } else if (roll < 0.75) {
    landed = await searchNaver(page, query, rng, signal, actions, mobile)
  } else {
    const yt = await searchYoutube(page, query, rng, signal, actions)
    landed = yt.length > 0 || actions.at(-1)?.engine === 'youtube'
    const watch = yt.filter((h) => !visited.has(h)).slice(0, 8)
    if (watch.length && rng() < 0.7) {
      await openHref(page, pick(rng, watch), visited, actions, rng, Math.min(stayMin, 20), Math.min(stayMax, 45), signal)
    }
  }
  // 죽은 프록시·타임아웃: 다른 엔진 한 번 더, 그래도 안 되면 이 bout 스킵
  if (!landed) {
    landed = await searchNaver(page, query, rng, signal, actions, mobile)
    if (!landed) landed = await searchGoogle(page, query, rng, signal, actions)
  }
  if (!landed) {
    actions.push({ do: 'wanderSkip', reason: 'net', query })
    return
  }

  const opens = between(rng, 1, 2)
  for (let i = 0; i < opens; i++) {
    checkAbort(signal)
    const links = (await collectLinks(page))
      .filter((h) => !isAdHref(h) && !visited.has(h))
      .filter((h) => !/google\.[a-z.]+\/(search|maps|aclk)/.test(h))
      .filter((h) => !/search\.naver\.com|nid\.naver/.test(h))
      .slice(0, 20)
    if (!links.length) break
    await openHref(page, pick(rng, links), visited, actions, rng, stayMin, stayMax, signal)
    if (rng() < 0.35) await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {})
  }

  const next = rng()
  const q2 = pick(rng, RANDOM_KEYWORDS)
  if (next < 0.45) {
    if (await searchNaver(page, q2, rng, signal, actions, mobile)) {
      const links = (await collectLinks(page)).filter((h) => !isAdHref(h) && !visited.has(h)).slice(0, 15)
      if (links.length && rng() < 0.75) {
        await openHref(page, pick(rng, links), visited, actions, rng, stayMin, stayMax, signal)
      }
    }
  } else if (next < 0.7) {
    if (await searchGoogle(page, q2, rng, signal, actions)) {
      const links = (await collectLinks(page)).filter((h) => !isAdHref(h) && !visited.has(h)).slice(0, 15)
      if (links.length && rng() < 0.75) {
        await openHref(page, pick(rng, links), visited, actions, rng, stayMin, stayMax, signal)
      }
    }
  } else if (next < 0.9) {
    const yt = await searchYoutube(page, q2, rng, signal, actions)
    const watch = yt.filter((h) => !visited.has(h)).slice(0, 8)
    if (watch.length) {
      await openHref(page, pick(rng, watch), visited, actions, rng, Math.min(stayMin, 18), Math.min(stayMax, 40), signal)
    }
  } else {
    const aside = pick(rng, [
      'https://gall.dcinside.com/',
      'https://www.daum.net/',
      'https://section.blog.naver.com/BlogHome.naver',
    ])
    if (!visited.has(aside)) {
      visited.add(aside)
      if (await gotoSafe(page, aside)) {
        actions.push({ do: 'open', kind: 'aside', url: aside })
        await humanScroll(page, rng, signal, between(rng, 2, 5))
        await sleep(between(rng, 800, 2000), signal)
      }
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
  if (!RANDOM_KEYWORDS.length) throw new Error('랜덤 키워드가 없습니다')
  const localKeywords = regionKeywords(region)
  const huntKeywords = localKeywords.length ? localKeywords : RANDOM_KEYWORDS

  const warm = region.warm || {}
  const minutesMin = warm.minutesMin || 4
  const minutesMax = warm.minutesMax || 9
  const wanderRatio = warm.wanderRatio || 0.65
  const stayMin = warm.stayMin || 12
  const stayMax = warm.stayMax || 55
  const targets = (region.targetGdids || []).map(String)

  const seed = (Date.now() ^ (profile.length * 2654435761)) >>> 0
  const rng = mulberry32(seed)
  const totalMs = between(rng, minutesMin, minutesMax) * 60 * 1000
  const wanderUntil = Date.now() + Math.floor(totalMs * wanderRatio)
  const hardStop = Date.now() + totalMs

  const entry = entryOf(profile)
  const persona = entry && readPersona(entry.dir)
  const device = persona?.deviceType === 'android' ? 'android' : 'desktop'
  const ui = device === 'android' ? 'mobile' : 'pc'

  const startedAt = new Date().toISOString()
  const actions = []
  const visited = new Set()
  const targetsHit = []
  const weStarted = !api.sessions.has(profile)

  if (weStarted) {
    await api.start({ profile, headless: !!headless, key })
  }
  const session = api.sessions.get(profile)
  if (!session) throw new Error('프로필을 켤 수 없습니다')

  const context = session.result.context
  await allowLocation(context)
  const page = await context.newPage()

  let lastResult = 'done'
  let aborted = false
  let netSkips = 0
  try {
    if (!(await gotoSafe(page, 'https://www.naver.com/', 25000))) {
      throw new Error('프록시로 페이지를 열 수 없습니다 (타임아웃/연결 끊김)')
    }

    while (Date.now() < wanderUntil) {
      checkAbort(signal)
      const before = actions.length
      await wanderBout(page, rng, signal, actions, visited, stayMin, stayMax, ui === 'mobile')
      if (actions.at(-1)?.do === 'wanderSkip') {
        netSkips++
        if (netSkips >= 3) throw new Error('프록시로 페이지를 열 수 없습니다 (연속 타임아웃)')
        await sleep(between(rng, 800, 2000), signal)
        continue
      }
      if (actions.length > before) netSkips = 0
    }

    const missed = [...targets]
    while (Date.now() < hardStop && (targets.length === 0 || missed.length > 0)) {
      checkAbort(signal)
      const query = pick(rng, huntKeywords)
      if (ui === 'mobile') {
        const listUrl = `https://m.place.naver.com/rest/list?sortingOrder=precision&query=${encodeURIComponent(query)}&level=top&entry=pll`
        if (!(await gotoSafe(page, listUrl))) continue
        actions.push({ do: 'search', engine: 'naver', ui: 'mobile', query, placeList: true })
        await humanScroll(page, rng, signal, between(rng, 2, 5))
        const found = await page.$$eval('a[href*="/place/"]', (as) =>
          as.map((a) => {
            const m = a.href.match(/\/place\/(\d+)/)
            return m ? { gdid: m[1], href: a.href.split('?')[0] } : null
          }).filter(Boolean),
        )
        const hit = found.find((f) => missed.includes(f.gdid)) || (targets.length === 0 ? found[0] : null)
        if (!hit) continue
        const home = `https://m.place.naver.com/place/${hit.gdid}/home?entry=pll`
        if (!(await gotoSafe(page, home))) continue
        await sleep(between(rng, 800, 1800), signal)
        const taps = await mobilePlaceActions(page, rng, signal)
        actions.push({ do: 'placeTap', gdid: hit.gdid, call: taps.called, way: taps.way })
        const tabsPresent = await page.$$eval('a[href*="/place/"]', (as, id) => {
          const names = new Set()
          for (const a of as) {
            const m = a.href.match(new RegExp(`/place/${id}/([a-z]+)`))
            if (m) names.add(m[1] === 'review' ? 'review' : m[1])
          }
          names.add('home')
          return [...names]
        }, hit.gdid)
        const order = shuffle(rng, tabsPresent.filter((t) => t !== 'home'))
        const visit = ['home', ...order.slice(0, between(rng, 1, 4))]
        const tabsVisited = []
        for (const tab of visit) {
          checkAbort(signal)
          const path =
            tab === 'review'
              ? `https://m.place.naver.com/place/${hit.gdid}/review/visitor?entry=pll`
              : `https://m.place.naver.com/place/${hit.gdid}/${tab}?entry=pll`
          if (!(await gotoSafe(page, path, 20000))) continue
          tabsVisited.push(tab)
          await readAWhile(page, rng, stayMin, stayMax, signal)
        }
        actions.push({
          do: 'place', gdid: hit.gdid, target: missed.includes(hit.gdid), ui: 'mobile',
          entry: home, tabsPresent, tabsVisited, tabsMissing: [],
          call: taps.called, way: taps.way,
        })
        if (missed.includes(hit.gdid)) {
          targetsHit.push(hit.gdid)
          missed.splice(missed.indexOf(hit.gdid), 1)
        }
      } else {
        if (!(await gotoSafe(page, 'https://www.naver.com/'))) continue
        await humanType(page, '#query', query, rng, signal)
        await page.keyboard.press('Enter')
        await page.waitForSelector('#place-main-section-root, a[href*="map.naver.com/p/entry/place"]', {
          timeout: 15000,
        }).catch(() => {})
        actions.push({ do: 'search', engine: 'naver', ui: 'pc', query })
        await humanScroll(page, rng, signal, between(rng, 2, 5))
        const found = await page.$$eval(
          '#place-main-section-root a[data-nlog-params], a[href*="map.naver.com/p/entry/place/"]',
          (as) =>
            as.map((a) => {
              let gdid = ''
              try {
                gdid = String(JSON.parse(a.getAttribute('data-nlog-params') || '{}').gdid || '')
              } catch { /* */ }
              if (!gdid) {
                const m = (a.href || '').match(/place\/(\d+)/)
                gdid = m ? m[1] : ''
              }
              return gdid ? { gdid, href: a.href } : null
            }).filter(Boolean),
        )
        const hit = found.find((f) => missed.includes(f.gdid))
        if (!hit && targets.length) continue
        if (!hit) break
        const entryUrl = `https://map.naver.com/p/entry/place/${hit.gdid}`
        if (!(await gotoSafe(page, entryUrl))) continue
        await sleep(2000, signal)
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
          const clicked = await page
            .locator(`a[data-nlog-area*="${tab}"], a[href*="${tab}"]`)
            .first()
            .click({ timeout: 5000 })
            .then(() => true)
            .catch(() => false)
          if (!clicked && tab !== 'home') {
            tabsMissing.push(tab)
            continue
          }
          tabsVisited.push(tab)
          await readAWhile(page, rng, stayMin, stayMax, signal)
        }
        actions.push({
          do: 'place', gdid: hit.gdid, target: true, ui: 'pc',
          entry: entryUrl, tabsPresent, tabsVisited, tabsMissing,
        })
        targetsHit.push(hit.gdid)
        missed.splice(missed.indexOf(hit.gdid), 1)
      }
      if (!targets.length) break
    }

    await page.close().catch(() => {})
  } catch (e) {
    aborted = e?.name === 'AbortError' || signal?.aborted
    lastResult = aborted ? 'stopped' : 'failed'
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
        reset: 'clean+persona',
      }
      writeSettings(dir, settings)
    } catch (e) {
      lastResult = 'resetFailed'
      actions.push({ do: 'reset', error: String(e?.message || e) })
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
  }
}
