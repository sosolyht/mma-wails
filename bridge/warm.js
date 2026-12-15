// Cookie-bot: wander (Google/Naver) then hunt target place gdids. Returns a work report.
import { readPersona } from 'anti-detect-browser'
import { entryOf, readSettings, writeSettings } from './files.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

async function humanType(page, selector, text, rng) {
  await page.click(selector, { timeout: 15000 }).catch(() => {})
  await page.fill(selector, '')
  for (const ch of text) {
    await page.type(selector, ch, { delay: between(rng, 60, 180) })
  }
}

async function gentleScroll(page, rng, times) {
  for (let i = 0; i < times; i++) {
    await page.mouse.wheel(0, between(rng, 200, 600))
    await sleep(between(rng, 400, 1200))
  }
}

async function readAWhile(page, rng, stayMin, stayMax) {
  const ms = between(rng, stayMin, stayMax) * 1000
  const end = Date.now() + ms
  while (Date.now() < end) {
    await gentleScroll(page, rng, 1)
    await sleep(between(rng, 800, 2000))
  }
}

function isAdHref(href) {
  if (!href) return true
  return /nid\.naver\.com|adcr\.naver|googleadservices|doubleclick|gclid=|n_media=|n_ad=/.test(href)
}

/**
 * @param {{ sessions: Map, start: Function, stop: Function }} api
 */
export async function warm(params, api) {
  const { profile, key, headless, region } = params
  if (!profile) throw new Error('프로필 이름이 없습니다')
  if (!region?.keywords?.length) throw new Error('키워드가 없습니다')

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
  const page = await context.newPage()

  let lastResult = 'done'
  try {
    // ---- wander ----
    while (Date.now() < wanderUntil) {
      const engine = rng() < 0.45 ? 'google' : 'naver'
      const query = pick(rng, region.keywords)
      if (engine === 'google') {
        await page.goto('https://www.google.com/', { waitUntil: 'domcontentloaded', timeout: 30000 })
        const box = 'textarea[name="q"], input[name="q"]'
        await humanType(page, box, query, rng)
        await page.keyboard.press('Enter')
        await page.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {})
        actions.push({ do: 'search', engine: 'google', ui: 'pc', query })
        await gentleScroll(page, rng, between(rng, 1, 3))
        const links = await page.$$eval('a[href^="http"]', (as) =>
          as.map((a) => a.href).filter((h) => !h.includes('google.') && !h.includes('youtube.com/results')),
        )
        const openable = links.filter((h) => !isAdHref(h) && !visited.has(h)).slice(0, 12)
        if (openable.length && rng() < 0.75) {
          const href = pick(rng, openable)
          visited.add(href)
          await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
          const kind = /blog\.naver|cafe\.naver/.test(href) ? 'blog' : 'page'
          actions.push({ do: 'open', kind, url: href })
          await readAWhile(page, rng, stayMin, stayMax)
        }
      } else if (ui === 'mobile') {
        const url = `https://m.search.naver.com/search.naver?where=m&query=${encodeURIComponent(query)}`
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
        actions.push({ do: 'search', engine: 'naver', ui: 'mobile', query })
        await gentleScroll(page, rng, between(rng, 1, 4))
        const links = await page.$$eval('a[href*="blog.naver"], a[href*="m.blog.naver"], a[href*="cafe.naver"]', (as) =>
          as.map((a) => a.href),
        )
        const openable = links.filter((h) => !isAdHref(h) && !visited.has(h))
        if (openable.length && rng() < 0.8) {
          const href = pick(rng, openable)
          visited.add(href)
          await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
          actions.push({ do: 'open', kind: 'blog', url: href })
          await readAWhile(page, rng, stayMin, stayMax)
        }
      } else {
        await page.goto('https://www.naver.com/', { waitUntil: 'domcontentloaded', timeout: 30000 })
        await humanType(page, '#query', query, rng)
        await page.keyboard.press('Enter')
        await page.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {})
        actions.push({ do: 'search', engine: 'naver', ui: 'pc', query })
        await gentleScroll(page, rng, between(rng, 1, 4))
        const links = await page.$$eval(
          '#place-main-section-root a[href], a[href*="blog.naver"], a[href*="cafe.naver"]',
          (as) => as.map((a) => ({ href: a.href, gdid: a.getAttribute('data-nlog-params') || '' })),
        )
        const content = links
          .filter((x) => x.href && !isAdHref(x.href) && !visited.has(x.href) && !/map\.naver\.com/.test(x.href))
          .map((x) => x.href)
        if (content.length && rng() < 0.8) {
          const href = pick(rng, content)
          visited.add(href)
          await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
          actions.push({ do: 'open', kind: 'blog', url: href })
          await readAWhile(page, rng, stayMin, stayMax)
        }
      }
      if (rng() < 0.12) {
        const aside = pick(rng, [
          'https://www.youtube.com/results?search_query=' + encodeURIComponent(query),
          'https://gall.dcinside.com/',
        ])
        if (!visited.has(aside)) {
          visited.add(aside)
          await page.goto(aside, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
          actions.push({ do: 'open', kind: 'aside', url: aside })
          await readAWhile(page, rng, Math.min(stayMin, 15), Math.min(stayMax, 35))
        }
      }
    }

    // ---- hunt targets ----
    const missed = [...targets]
    while (Date.now() < hardStop && (targets.length === 0 || missed.length > 0)) {
      const query = pick(rng, region.keywords)
      if (ui === 'mobile') {
        const listUrl = `https://m.place.naver.com/rest/list?sortingOrder=precision&query=${encodeURIComponent(query)}&level=top&entry=pll`
        await page.goto(listUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
        actions.push({ do: 'search', engine: 'naver', ui: 'mobile', query, placeList: true })
        await gentleScroll(page, rng, between(rng, 2, 5))
        const found = await page.$$eval('a[href*="/place/"]', (as) =>
          as.map((a) => {
            const m = a.href.match(/\/place\/(\d+)/)
            return m ? { gdid: m[1], href: a.href.split('?')[0] } : null
          }).filter(Boolean),
        )
        const hit = found.find((f) => missed.includes(f.gdid)) || (targets.length === 0 ? found[0] : null)
        if (!hit) continue
        const home = `https://m.place.naver.com/place/${hit.gdid}/home?entry=pll`
        await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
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
          const path =
            tab === 'review'
              ? `https://m.place.naver.com/place/${hit.gdid}/review/visitor?entry=pll`
              : `https://m.place.naver.com/place/${hit.gdid}/${tab}?entry=pll`
          await page.goto(path, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {})
          tabsVisited.push(tab)
          await readAWhile(page, rng, stayMin, stayMax)
        }
        actions.push({
          do: 'place',
          gdid: hit.gdid,
          target: missed.includes(hit.gdid),
          ui: 'mobile',
          entry: home,
          tabsPresent,
          tabsVisited,
          tabsMissing: [],
        })
        if (missed.includes(hit.gdid)) {
          targetsHit.push(hit.gdid)
          missed.splice(missed.indexOf(hit.gdid), 1)
        }
      } else {
        await page.goto('https://www.naver.com/', { waitUntil: 'domcontentloaded', timeout: 30000 })
        await humanType(page, '#query', query, rng)
        await page.keyboard.press('Enter')
        await page.waitForSelector('#place-main-section-root, a[href*="map.naver.com/p/entry/place"]', {
          timeout: 15000,
        }).catch(() => {})
        actions.push({ do: 'search', engine: 'naver', ui: 'pc', query })
        await gentleScroll(page, rng, between(rng, 1, 4))
        const found = await page.$$eval(
          '#place-main-section-root a[data-nlog-params], a[href*="map.naver.com/p/entry/place/"]',
          (as) =>
            as.map((a) => {
              let gdid = ''
              try {
                const p = JSON.parse(a.getAttribute('data-nlog-params') || '{}')
                gdid = String(p.gdid || '')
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
        await page.goto(entryUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
        await sleep(2000)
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
          await readAWhile(page, rng, stayMin, stayMax)
        }
        actions.push({
          do: 'place',
          gdid: hit.gdid,
          target: true,
          ui: 'pc',
          entry: entryUrl,
          tabsPresent,
          tabsVisited,
          tabsMissing,
        })
        targetsHit.push(hit.gdid)
        missed.splice(missed.indexOf(hit.gdid), 1)
      }
      if (!targets.length) break
    }

    await page.close().catch(() => {})
  } catch (e) {
    lastResult = 'failed'
    await page.close().catch(() => {})
    if (weStarted) await api.stop({ profile }).catch(() => {})
    throw e
  }

  if (weStarted) {
    await api.stop({ profile }).catch(() => {})
  }

  const endedAt = new Date().toISOString()
  const seconds = Math.max(1, Math.round((Date.now() - Date.parse(startedAt)) / 1000))
  const targetsMissed = targets.filter((t) => !targetsHit.includes(t))
  try {
    const dir = entry?.dir
    if (dir) {
      const settings = readSettings(dir)
      settings.warm = {
        seconds,
        visits: actions.length,
        targetsHit: targetsHit.length,
        lastAt: Math.floor(Date.now() / 1000),
        lastResult,
      }
      writeSettings(dir, settings)
    }
  } catch {
    // summary is best-effort; the warm-logs file is the source of truth
  }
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
