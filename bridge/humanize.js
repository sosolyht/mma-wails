// Persona-based human-like Playwright actions (ghost-cursor + timing/typos).
import { createCursor } from 'ghost-cursor-playwright'

export function abortErr() {
  const e = new Error('중지됨')
  e.name = 'AbortError'
  return e
}

export function checkAbort(signal) {
  if (signal?.aborted) throw abortErr()
}

export function sleep(ms, signal) {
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

export function mulberry32(a) {
  return function () {
    let t = (a += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)]
}

export function shuffle(rng, arr) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export function between(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1))
}

export function isAdHref(href) {
  if (!href) return true
  // 파워링크·클릭광고(ader) · 구글 ads · 로그인 유도
  return /nid\.naver\.com|ader\.naver|adcr\.naver|ad\.naver\.com|googleadservices|doubleclick|gclid=|n_media=|n_ad=|nad-a\d+/i.test(
    href,
  )
}

export function isLoginHref(href) {
  return /nid\.naver\.com\/nidlogin|accounts\.google\.com\/.+\/signin|accounts\.google\.com\/ServiceLogin/i.test(
    href || '',
  )
}

// 고객센터·계정·정책·동의·헬프 — 클릭/체류 금지
export function isJunkHref(href) {
  if (!href) return true
  if (/^chrome-error:|^chrome:\/\//i.test(href)) return true
  if (isLoginHref(href)) return true
  // 구글 봇/캡차·동의·계정·헬프 — 클릭/체류 금지
  if (/google\.[^/\s]+\/sorry|ipv4\.google\.com\/sorry|recaptcha|captcha/i.test(href)) return true
  return /support\.google\.com|accounts\.google\.com|policies\.google\.com|consent\.google|myaccount\.google|safebrowsing\.google|help\.naver\.com|nid\.naver\.com\/.+\/help|customerservice|customer.?center|고객센터|support\.naver|help\.google|google\.[^/\s]+\/(?:intl\/[^/]+\/)?(?:support|policies|account|help)|adssettings\.google|chrome\.google\.com\/webstore/i.test(
    href,
  )
}

export function isBadPage(url) {
  return !url || isJunkHref(url) || isAdHref(url) || /chrome-error:\/\//i.test(url)
}

const NEAR = {
  a: 'sqwz',
  s: 'awedx',
  d: 'swerfc',
  f: 'drtgvc',
  g: 'ftyhbv',
  h: 'gyujnb',
  j: 'huiknm',
  k: 'jiolm',
  l: 'kop',
  q: 'wa',
  w: 'qeas',
  e: 'wrsd',
  r: 'etdf',
  t: 'ryfg',
  y: 'tugh',
  u: 'yihj',
  i: 'uojk',
  o: 'ipkl',
  p: 'ol',
  z: 'asx',
  x: 'zsdc',
  c: 'xdfv',
  v: 'cfgb',
  b: 'vghn',
  n: 'bhjm',
  m: 'njk',
}

function mistypeChar(rng, ch) {
  const low = ch.toLowerCase()
  const pool = NEAR[low]
  if (!pool) return pick(rng, 'abcdefghijklmnopqrstuvwxyz'.split(''))
  const wrong = pool[Math.floor(rng() * pool.length)]
  return ch === low ? wrong : wrong.toUpperCase()
}

export function rollPersona(rng) {
  const pace = pick(rng, ['slow', 'normal', 'fast'])
  const paceMul = pace === 'slow' ? 1.35 : pace === 'fast' ? 0.72 : 1
  return {
    pace,
    paceMul,
    typoRate: 0.02 + rng() * 0.1,
    thinkMin: Math.round(700 * paceMul),
    thinkMax: Math.round(3400 * paceMul),
    scrollStyle: pick(rng, ['flick', 'read', 'skim']),
    overshootSpread: between(rng, 6, 16),
    overshootRadius: between(rng, 90, 150),
    typeDelayMin: Math.round(90 * paceMul),
    typeDelayMax: Math.round(280 * paceMul),
    wordPauseMin: Math.round(180 * paceMul),
    wordPauseMax: Math.round(700 * paceMul),
    clickHesitate: [Math.round(60 * paceMul), Math.round(420 * paceMul)],
    arriveBursts: pace === 'fast' ? [1, 2] : pace === 'slow' ? [2, 5] : [1, 4],
  }
}

/**
 * @param {import('playwright-core').Page} page
 * @param {() => number} rng
 * @param {AbortSignal} [signal]
 */
export async function createHuman(page, rng, signal) {
  const persona = rollPersona(rng)
  const cursor = await createCursor(page, {
    overshootSpread: persona.overshootSpread,
    overshootRadius: persona.overshootRadius,
    debug: false,
  })

  async function think(extraMin, extraMax) {
    checkAbort(signal)
    const lo = extraMin ?? persona.thinkMin
    const hi = extraMax ?? persona.thinkMax
    await sleep(between(rng, lo, hi), signal)
  }

  async function scroll(bursts) {
    checkAbort(signal)
    const style = persona.scrollStyle
    const n = bursts ?? between(rng, style === 'skim' ? 2 : 3, style === 'read' ? 8 : 6)
    for (let i = 0; i < n; i++) {
      checkAbort(signal)
      const up = rng() < (style === 'read' ? 0.22 : 0.14)
      let delta
      if (style === 'flick') delta = up ? -between(rng, 120, 360) : between(rng, 180, 560)
      else if (style === 'skim') delta = up ? -between(rng, 60, 160) : between(rng, 280, 720)
      else delta = up ? -between(rng, 60, 180) : between(rng, 90, 320)
      await page.mouse.wheel(0, delta)
      await sleep(between(rng, Math.round(200 * persona.paceMul), Math.round(950 * persona.paceMul)), signal)
      if (style === 'read' && rng() < 0.35) {
        await sleep(between(rng, Math.round(600 * persona.paceMul), Math.round(2000 * persona.paceMul)), signal)
      } else if (rng() < 0.18) {
        await sleep(between(rng, Math.round(400 * persona.paceMul), Math.round(1400 * persona.paceMul)), signal)
      }
    }
  }

  async function arrive() {
    checkAbort(signal)
    await think(persona.thinkMin, Math.round(persona.thinkMax * 0.7))
    if (rng() < 0.55) {
      await cursor.actions.randomMove(0.3).catch(() => {})
      await think(200, 800)
    }
    const [lo, hi] = persona.arriveBursts
    await scroll(between(rng, lo, hi))
    await think()
  }

  async function click(selector, opts = {}) {
    checkAbort(signal)
    const wait = opts.waitForSelector ?? 15000
    let ok = false
    try {
      await cursor.actions.click(
        {
          target: selector,
          waitBeforeClick: persona.clickHesitate,
        },
        {
          paddingPercentage: between(rng, 10, 35),
          waitForSelector: wait,
          waitBeforeMove: [Math.round(80 * persona.paceMul), Math.round(500 * persona.paceMul)],
        },
      )
      ok = true
    } catch {
      ok = await page
        .locator(selector)
        .first()
        .click({ timeout: wait })
        .then(() => true)
        .catch(() => false)
    }
    if (ok) await think(120, 600)
    return ok
  }

  async function type(selector, text) {
    checkAbort(signal)
    await click(selector)
    const loc = page.locator(selector).first()
    await loc.fill('').catch(() => {})
    await think(150, 500)

    for (let i = 0; i < text.length; i++) {
      checkAbort(signal)
      const ch = text[i]
      // occasional typo on latin letters
      if (/[a-zA-Z]/.test(ch) && rng() < persona.typoRate) {
        const wrong = mistypeChar(rng, ch)
        await loc.pressSequentially(wrong, {
          delay: between(rng, persona.typeDelayMin, persona.typeDelayMax),
        })
        await sleep(between(rng, 120, 380), signal)
        await page.keyboard.press('Backspace')
        await sleep(between(rng, 80, 260), signal)
      }
      await loc.pressSequentially(ch, {
        delay: between(rng, persona.typeDelayMin, persona.typeDelayMax),
      })
      if (/\s/.test(ch) || rng() < 0.07) {
        await sleep(between(rng, persona.wordPauseMin, persona.wordPauseMax), signal)
      }
    }
    await think(200, 900)
  }

  async function read(stayMin, stayMax) {
    const ms = between(rng, stayMin, stayMax) * 1000
    const end = Date.now() + ms
    while (Date.now() < end) {
      checkAbort(signal)
      await scroll(between(rng, 1, 3))
      await sleep(between(rng, Math.round(700 * persona.paceMul), Math.round(2400 * persona.paceMul)), signal)
    }
  }

  async function bailIfJunk() {
    const url = page.url()
    if (!isBadPage(url)) return false
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
    // 로그인·광고 랜딩은 바로 이탈
    if (!isLoginHref(url) && !isAdHref(url)) await think(400, 1200)
    return true
  }

  async function safeGoto(url, timeout = 30000, note) {
    if (isJunkHref(url) || isAdHref(url)) return false
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout })
      if (isBadPage(page.url())) {
        note?.(`연결 실패: junk · ${page.url().slice(0, 64)}`)
        return false
      }
      return true
    } catch (e) {
      if (e?.name === 'AbortError') throw e
      return false
    }
  }

  async function searchByUrl(engine, query, mobile, note) {
    let url
    if (engine === 'google') {
      url = 'https://www.google.com/search?hl=ko&q=' + encodeURIComponent(query)
    } else if (engine === 'youtube') {
      url = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query)
    } else {
      url = mobile
        ? `https://m.search.naver.com/search.naver?where=m&query=${encodeURIComponent(query)}`
        : `https://search.naver.com/search.naver?query=${encodeURIComponent(query)}`
    }
    if (!(await safeGoto(url, 30000, note))) return false
    await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {})
    if (await bailIfJunk()) return false
    await scroll(between(rng, 2, 5))
    return true
  }

  async function searchHomeType(engine, query, mobile, note) {
    let home
    let box
    if (engine === 'google') {
      home = 'https://www.google.com/?hl=ko'
      box = 'textarea[name="q"], input[name="q"]'
    } else if (engine === 'youtube') {
      home = 'https://www.youtube.com/'
      box = 'input#search, input[name="search_query"]'
    } else if (mobile) {
      home = 'https://m.naver.com/'
      box = '#query, input[name="query"]'
    } else {
      home = 'https://www.naver.com/'
      box = '#query'
    }

    if (!(await safeGoto(home, 30000, note))) return false
    if (await bailIfJunk()) return false
    await arrive()

    try {
      await type(box, query)
      await think(200, 700)
      await page.keyboard.press('Enter')
      await page.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {})
      if (await bailIfJunk()) return false
      await think()
      await scroll(between(rng, 2, 6))
      return true
    } catch (e) {
      if (e?.name === 'AbortError') throw e
      note?.(`검색창 실패 → URL 검색 (${engine})`)
      return searchByUrl(engine, query, mobile, note)
    }
  }

  /**
   * @param {'naver'|'google'|'youtube'} engine
   */
  async function search(engine, query, { mobile = false, note } = {}) {
    checkAbort(signal)
    // mostly home+type; rare URL shortcut (still after a think)
    if (rng() < 0.12) {
      await think()
      return searchByUrl(engine, query, mobile, note)
    }
    return searchHomeType(engine, query, mobile, note)
  }

  return {
    persona,
    page,
    cursor,
    think,
    scroll,
    arrive,
    click,
    type,
    read,
    bailIfJunk,
    safeGoto,
    search,
  }
}
