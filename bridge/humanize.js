// Persona-based human-like Playwright actions (ghost-cursor + timing/typos).
import { createCursor } from 'ghost-cursor-playwright'
import { netCode, siteOf } from './net-diag.js'
import { openUrl } from './open-url.js'
import { readPage } from './page-read.js'
import { rollPersona } from './persona.js'
import { revealHandle } from './reveal.js'
import { typeHangul } from './hangul.js'
import { touchSwipe, touchTap } from './touch.js'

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

function isHandle(target) {
  return !!(target && typeof target === 'object' && typeof target.evaluate === 'function' && typeof target.boundingBox === 'function')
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
  return /nid\.naver\.com(?:\/|$)|accounts\.google\.com\/.+\/signin|accounts\.google\.com\/ServiceLogin/i.test(
    href || '',
  )
}

/** 쇼핑·스마트스토어 — 로그인 유도·쿠키봇 무관. */
export function isShoppingHref(href) {
  return /shopping\.naver\.com|smartstore\.naver\.com|msearch\.shopping|cr\.shopping\.naver|order\.naver\.com|pay\.naver\.com/i.test(
    href || '',
  )
}

// 고객센터·계정·정책·동의·헬프·쇼핑·로그인 — 클릭/체류 금지
export function isJunkHref(href) {
  if (!href) return true
  if (/^chrome-error:|^chrome:\/\//i.test(href)) return true
  if (isLoginHref(href)) return true
  if (isShoppingHref(href)) return true
  // 구글 봇/캡차·동의·계정·헬프·고급검색 — 클릭/체류 금지
  if (/google\.[^/\s]+\/sorry|ipv4\.google\.com\/sorry|recaptcha|captcha/i.test(href)) return true
  if (/google\.[^/\s]+\/advanced_search|google\.[^/\s]+\/advanced_image_search/i.test(href)) return true
  return /support\.google\.com|accounts\.google\.com|policies\.google\.com|consent\.google|myaccount\.google|safebrowsing\.google|help\.naver\.com|help\.pay\.naver|m\.help\.pay\.naver|nid\.naver\.com\/.+\/help|customerservice|customer.?center|고객센터|support\.naver|help\.google|google\.[^/\s]+\/(?:intl\/[^/]+\/)?(?:support|policies|account|help)|adssettings\.google|chrome\.google\.com\/webstore/i.test(
    href,
  )
}

const normQuery = (s) => String(s || '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
const sameQuery = (a, b) => normQuery(a) === normQuery(b)

const QUERY_KEYS = { naver: 'query', google: 'q', youtube: 'search_query' }
const RESULT_URLS = {
  naver: /search\.naver\.com\/search\.naver/i,
  google: /google\.[a-z.]+\/search/i,
  youtube: /youtube\.com\/results/i,
}

export function searchState(engine, url) {
  try {
    const u = new URL(url)
    const p = u.searchParams
    return {
      host: u.host,
      query: p.get(QUERY_KEYS[engine] || 'query') || '',
      tab: p.get('ssc') || p.get('where') || p.get('tbm') || p.get('udm') || '',
    }
  } catch {
    return { host: '', query: '', tab: '' }
  }
}

export function onMainSearchTab(engine, url) {
  let p
  try {
    p = new URL(url).searchParams
  } catch {
    return false
  }
  if (engine === 'google') return !p.get('tbm') && !p.get('udm')
  if (engine === 'youtube') return true
  const ssc = p.get('ssc') || ''
  const where = p.get('where') || ''
  return (!ssc || /^tab\.(m|nx)\.all$/.test(ssc)) && (!where || /^(m|nexearch)$/.test(where))
}

export function searchLanded(engine, url, query) {
  return (RESULT_URLS[engine] || RESULT_URLS.naver).test(url || '') &&
    onMainSearchTab(engine, url) && sameQuery(searchState(engine, url).query, query)
}

export function isBadPage(url) {
  return !url || isJunkHref(url) || isAdHref(url) || /chrome-error:\/\//i.test(url)
}

// URL은 정상인데 본문만 에러인 경우 (네이버 접속불가 등)
export async function pageLooksBlocked(page) {
  const text = await page.locator('body').innerText({ timeout: 2000 }).catch(() => '')
  if (!text) return false
  return /현재 서비스 접속이 불가|서비스 접속이 원활하지 않습니다|일시적으로 접속이 불가능|접속이 제한|요청이 많아|이용이 제한|Too many requests|Access Denied|ERR_TUNNEL|ERR_PROXY/i.test(
    text.slice(0, 2500),
  )
}

// 구글 쿠키 동의 오버레이 — URL은 google.com 그대로라 junk로 안 걸림. 거부 우선.
export async function dismissGoogleConsent(page) {
  const labels = ['모두 거부', 'Reject all', '모든 쿠키 거부', 'Reject All', '모두 수락', 'Accept all', 'Accept All']
  const ids = ['#W0wltc', '#L2AGLb', 'button[aria-label*="Reject"]', 'button[aria-label*="Accept all"]']
  const tryRoot = async (root) => {
    for (const name of labels) {
      const btn = root.getByRole('button', { name, exact: true })
      if (await btn.first().isVisible({ timeout: 350 }).catch(() => false)) {
        await btn.first().click({ timeout: 2500 }).catch(() => {})
        return true
      }
    }
    for (const sel of ids) {
      const loc = root.locator(sel).first()
      if (await loc.isVisible({ timeout: 250 }).catch(() => false)) {
        await loc.click({ timeout: 2500 }).catch(() => {})
        return true
      }
    }
    return false
  }
  try {
    if (await tryRoot(page)) return true
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue
      const u = frame.url() || ''
      if (!/google|consent/i.test(u)) continue
      if (await tryRoot(frame).catch(() => false)) return true
    }
  } catch { /* */ }
  return false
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

/** 한글 음절을 쪼개 모음·받침·초성 중 하나만 틀리게 한다 (옆 글쇠 느낌). 한글이 아니면 null. */
const NEAR_JUNG = { 0: [4, 20, 1], 1: [5, 0], 2: [6, 3], 3: [7, 2], 4: [0, 8, 20], 5: [1, 9], 6: [2, 10], 7: [3, 11], 8: [13, 4], 9: [14, 5], 12: [17, 8], 13: [8, 17], 17: [13, 18], 18: [17, 20], 20: [0, 4, 18] }
const NEAR_JONG = [0, 1, 4, 8, 16, 17, 21]
function mistypeHangul(rng, ch) {
  const code = ch.charCodeAt(0) - 0xac00
  if (code < 0 || code > 11171) return null
  let cho = Math.floor(code / 588)
  let jung = Math.floor((code % 588) / 28)
  let jong = code % 28
  const kind = rng()
  if (kind < 0.4 && NEAR_JUNG[jung]) {
    jung = pick(rng, NEAR_JUNG[jung])
  } else if (kind < 0.75) {
    jong = jong === 0 ? pick(rng, NEAR_JONG.slice(1)) : 0 // 받침을 빼먹거나 잘못 붙임
  } else {
    cho = Math.max(0, Math.min(18, cho + (rng() < 0.5 ? -1 : 1)))
  }
  const out = String.fromCharCode(0xac00 + cho * 588 + jung * 28 + jong)
  return out === ch ? null : out
}

function mistypeChar(rng, ch) {
  const low = ch.toLowerCase()
  const pool = NEAR[low]
  if (!pool) return pick(rng, 'abcdefghijklmnopqrstuvwxyz'.split(''))
  const wrong = pool[Math.floor(rng() * pool.length)]
  return ch === low ? wrong : wrong.toUpperCase()
}

export { rollPersona }

/**
 * @param {import('playwright-core').Page} page
 * @param {() => number} rng
 * @param {AbortSignal} [signal]
 */
export async function createHuman(page, rng, signal, opts = {}) {
  const mobile = !!opts.mobile
  const persona = opts.persona || rollPersona(rng)
  let drift = 1
  const tempo = () => {
    drift = Math.min(1.25, Math.max(0.8, drift + (rng() - 0.5) * 0.08))
    return persona.paceMul * drift
  }
  const paced = (a, b) => {
    const t = tempo()
    return between(rng, Math.round(a * t), Math.round(b * t))
  }
  const cursor = mobile ? null : await createCursor(page, {
    overshootSpread: persona.overshootSpread,
    overshootRadius: persona.overshootRadius,
    debug: false,
  })

  async function think(extraMin, extraMax) {
    checkAbort(signal)
    if (extraMin === undefined) {
      tempo()
      await sleep(Math.round(between(rng, persona.thinkMin, persona.thinkMax) * drift), signal)
      return
    }
    await sleep(paced(extraMin, extraMax ?? extraMin), signal)
  }

  async function scroll(bursts) {
    checkAbort(signal)
    const base = persona.scrollStyle
    const n = bursts ?? between(rng, base === 'skim' ? 2 : 3, base === 'read' ? 8 : 6)
    const vp = mobile && n > 0
      ? page.viewportSize() || await readPage(page, () => ({ width: innerWidth, height: innerHeight })).catch(() => ({ width: 360, height: 640 }))
      : null
    for (let i = 0; i < n; i++) {
      checkAbort(signal)
      const style = base === 'mixed' ? pick(rng, ['flick', 'read', 'skim']) : base
      const up = rng() < persona.scrollUp * (style === 'read' ? 1.4 : 0.8)
      const roll = rng()
      let delta
      if (style === 'read' || roll < 0.28) delta = between(rng, 48, 180)
      else if (roll < 0.58) delta = between(rng, 160, 420)
      else if (roll < 0.84) delta = between(rng, 380, 760)
      else delta = between(rng, 700, 1180)
      if (style === 'skim' && rng() < 0.45) delta = Math.max(delta, between(rng, 520, 980))
      if (style === 'flick' && rng() < 0.35) delta = Math.max(delta, between(rng, 640, 1100))
      if (up) delta = -Math.round(delta * (0.4 + rng() * 0.45))
      delta = Math.round(delta * persona.scrollGain)
      if (mobile) {
        const x = vp.width * (persona.thumbX + (rng() - 0.5) * 0.22)
        const y = vp.height * (0.42 + rng() * 0.32)
        const ok = await touchSwipe(page, x, y, delta, signal)
        if (!ok) await touchSwipe(page, x, y, delta, signal)
      } else {
        const wheeled = await Promise.race([
          page.mouse.wheel(0, delta).then(() => true, () => false),
          sleep(2500, signal).then(() => false),
        ])
        if (!wheeled) {
          await Promise.race([
            page.mouse.wheel(0, delta).catch(() => {}),
            sleep(2500, signal).then(() => {}),
          ])
        }
      }
      await sleep(paced(200, 950), signal)
      if (style === 'read' && rng() < 0.35) {
        await sleep(paced(600, 2000), signal)
      } else if (rng() < 0.18) {
        await sleep(paced(400, 1400), signal)
      }
    }
  }

  async function arrive() {
    checkAbort(signal)
    await sleep(between(rng, persona.thinkMin, Math.max(persona.thinkMin, Math.round(persona.thinkMax * 0.7))), signal)
    if (!mobile && rng() < 0.55) {
      await cursor.actions.randomMove(0.3).catch(() => {})
      await think(200, 800)
    }
    const [lo, hi] = persona.arriveBursts
    await scroll(between(rng, lo, hi))
    await think()
  }

  async function click(target, opts = {}) {
    checkAbort(signal)
    const wait = opts.waitForSelector ?? 15000
    const noWaitAfter = opts.noWaitAfter === true
    const selector = typeof target === 'string' ? target : null
    const loc = selector ? page.locator(selector).first() : null
    const handle = isHandle(target)
      ? target
      : await loc?.elementHandle({ timeout: wait }).catch(() => null)
    let saw = false
    const watch = async (at) => {
      if (at) {
        await readPage(page, (b) => {
          const same = (el) => {
            const r = el.getBoundingClientRect()
            return Math.abs(r.x - b.x) < 2 && Math.abs(r.y - b.y) < 2
              && Math.abs(r.width - b.width) < 2 && Math.abs(r.height - b.height) < 2
          }
          let target = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
          while (target && !same(target)) target = target.parentElement
          target ||= [...document.querySelectorAll('a, button, input, textarea, [role="button"], [role="tab"]')].find(same)
          globalThis.__mmaClickWait = new Promise((resolve) => {
            if (!target) return resolve(false)
            const done = () => resolve(true)
            target.addEventListener('click', done, { capture: true, once: true })
            setTimeout(() => {
              target.removeEventListener('click', done, true)
              resolve(false)
            }, 15000)
          })
          return true
        }, at).catch(() => {})
        readPage(page, () => globalThis.__mmaClickWait).then((v) => { saw = v === true }, () => {})
      }
    }
    if (handle) {
      await revealHandle(page, handle, mobile, signal)
      if (!mobile) await watch(await handle.boundingBox().catch(() => null))
    }
    const before = page.url()
    const landed = async () => page.url() !== before || saw
    let over = false
    const stale = () => over || saw || page.url() !== before
    const waitStableBox = async () => {
      let prev = null
      let same = 0
      const end = Date.now() + Math.min(wait, 2500)
      while (Date.now() < end) {
        checkAbort(signal)
        const box = await handle?.boundingBox().catch(() => null)
        if (box && box.width >= 2 && box.height >= 2) {
          if (
            prev
            && Math.abs(box.x - prev.x) < 1
            && Math.abs(box.y - prev.y) < 1
            && Math.abs(box.width - prev.width) < 1
            && Math.abs(box.height - prev.height) < 1
          ) {
            same += 1
            if (same >= 2) return box
          } else {
            same = 0
          }
          prev = box
        }
        await sleep(50, signal)
      }
      return prev
    }
    const tapBox = async () => {
      const box = await waitStableBox()
      if (!box || box.width < 2 || box.height < 2) return false
      const vp = page.viewportSize()
        || await readPage(page, () => ({ width: innerWidth, height: innerHeight })).catch(() => ({ width: 360, height: 640 }))
      const left = Math.max(box.x, 1)
      const top = Math.max(box.y, 1)
      const right = Math.min(box.x + box.width, vp.width - 1)
      const bottom = Math.min(box.y + box.height, vp.height - 1)
      if (right - left < 2 || bottom - top < 2) return false
      const x = left + (right - left) * Math.min(0.8, Math.max(0.2, persona.tapBias + (rng() - 0.5) * 0.3))
      const y = top + (bottom - top) * (0.32 + rng() * 0.36)
      const hittable = await readPage(page, (want) => {
        const n = document.elementFromPoint(want.x, want.y)
        let el = n
        while (el) {
          const r = el.getBoundingClientRect()
          if (
            Math.abs(r.x - want.bx) < 2
            && Math.abs(r.y - want.by) < 2
            && Math.abs(r.width - want.bw) < 2
            && Math.abs(r.height - want.bh) < 2
          ) return true
          el = el.parentElement
        }
        return false
      }, { x, y, bx: box.x, by: box.y, bw: box.width, bh: box.height }).catch(() => false)
      if (stale()) return false
      if (!hittable) {
        await revealHandle(page, handle, mobile, signal)
        return false
      }
      await watch(box)
      if (stale()) return false
      return touchTap(page, x, y, signal)
    }
    const run = async () => {
      if (mobile) {
        if (!handle) return false
        await sleep(between(rng, ...persona.clickHesitate), signal)
        for (let i = 0; i < 3; i++) {
          if (stale()) return landed()
          const tapped = await tapBox()
          if (tapped || await landed()) {
            const until = Date.now() + 700
            while (Date.now() < until) {
              if (await landed()) return true
              await sleep(40, signal)
            }
          } else {
            await sleep(80, signal)
          }
        }
        return landed()
      }
      if (selector && noWaitAfter) {
        try {
          await cursor.actions.move(selector, {
            paddingPercentage: between(rng, 10, 35),
            waitForSelector: wait,
            waitBeforeMove: [Math.round(80 * persona.paceMul), Math.round(500 * persona.paceMul)],
          })
        } catch { /* 이동 실패해도 아래 클릭으로 시도 */ }
        return (loc || handle)
          .click({ timeout: wait, noWaitAfter: true })
          .then(() => true)
          .catch(() => false)
      }
      if (selector) {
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
          return true
        } catch {
          return loc
            .click({ timeout: wait, noWaitAfter })
            .then(() => true)
            .catch(() => false)
        }
      }
      if (!handle) return false
      return handle.click({ timeout: wait, noWaitAfter }).then(() => true).catch(() => false)
    }
    const cap = opts.timeoutMs ?? wait + 4000
    let ok = false
    let finished = false
    const running = run().then((v) => {
      finished = true
      return v
    })
    const deadline = Date.now() + cap
    while (Date.now() < deadline) {
      if (await landed()) {
        ok = true
        break
      }
      const step = await Promise.race([
        running.then((v) => ({ done: true, v })),
        sleep(120, signal).then(() => ({ done: false })),
      ])
      if (step.done) {
        ok = step.v || await landed()
        break
      }
    }
    if (!ok && !finished) ok = await landed()
    if (mobile) over = true
    if (ok) await think(120, 600)
    return ok
  }

  async function type(selector, text) {
    checkAbort(signal)
    await click(selector)
    const loc = page.locator(selector).first()
    const current = await loc.inputValue().catch(() => '')
    if (current) {
      await loc.press('End', { timeout: 3000 })
      for (let i = 0; i < current.length + 1; i++) {
        await loc.press('Backspace', { timeout: 3000 })
        await sleep(paced(40, 140), signal)
      }
      // 커서가 중간에 있었으면 뒷부분이 남는다.
      const left = await loc.inputValue().catch(() => '')
      for (let i = 0; i < left.length; i++) {
        await loc.press('Delete', { timeout: 3000 })
        await sleep(paced(40, 140), signal)
      }
    }
    await think(150, 500)

    let burstLeft = 0
    const keyDelay = () => {
      tempo()
      const base = between(rng, persona.typeDelayMin, persona.typeDelayMax) * drift
      if (!persona.typeBurst) return Math.round(base)
      if (burstLeft <= 0) {
        burstLeft = between(rng, 2, 5)
        return Math.round(base * 1.8)
      }
      burstLeft--
      return Math.round(base * 0.6)
    }
    const backspace = async (n) => {
      for (let k = 0; k < n; k++) {
        await page.keyboard.press('Backspace')
        await sleep(paced(70, 200), signal)
      }
    }
    const typeChunk = async (chunk) => {
      for (const piece of chunk) {
        const delay = keyDelay()
        if (!(await typeHangul(page, piece, delay, (ms) => sleep(ms, signal)))) {
          await loc.pressSequentially(piece, { delay })
        }
      }
    }
    for (let i = 0; i < text.length; i++) {
      checkAbort(signal)
      const ch = text[i]
      const roll = rng()
      const wrong = /[a-zA-Z]/.test(ch) ? mistypeChar(rng, ch) : mistypeHangul(rng, ch)
      if (wrong && roll < persona.typoRate) {
        // 틀리게 치고 → 바로 알아채 지우기, 또는 한두 글자 더 치고 나서 알아채 같이 지우기
        await typeChunk(wrong)
        const extra = rng() < 0.3 ? Math.min(text.length - i - 1, 1 + Math.floor(rng() * 2)) : 0
        if (extra) await typeChunk(text.slice(i + 1, i + 1 + extra))
        await sleep(paced(220, 650), signal)
        await backspace(1 + extra)
        await sleep(paced(80, 260), signal)
        await typeChunk(text.slice(i, i + 1 + extra))
        i += extra
      } else if (ch !== ' ' && roll > 1 - persona.typoRate * 0.35) {
        // 띄어쓰기를 잘못 눌렀다 지움
        await typeChunk(' ')
        await sleep(paced(150, 450), signal)
        await backspace(1)
        await typeChunk(ch)
      } else {
        await typeChunk(ch)
      }
      if (/\s/.test(ch) || rng() < persona.pauseRate) {
        await sleep(between(rng, persona.wordPauseMin, persona.wordPauseMax), signal)
      }
    }
    // 다 치고 잠깐 멈춰 다시 읽어 봄
    if (rng() < persona.rereadRate) await sleep(paced(300, 900), signal)
    await think(200, 900)
  }

  async function read(stayMin, stayMax) {
    const ms = between(rng, stayMin, stayMax) * 1000
    const end = Date.now() + ms
    while (Date.now() < end) {
      checkAbort(signal)
      await scroll(between(rng, 1, 3))
      const rest = rng() < persona.idleRate ? paced(2500, 7000) : paced(700, 2400)
      await sleep(Math.max(0, Math.min(rest, end - Date.now())), signal)
    }
  }

  const navOpts = { waitUntil: 'domcontentloaded', timeout: 15000 }

  async function historyIndex() {
    let cdp
    try {
      cdp = await page.context().newCDPSession(page)
      const h = await cdp.send('Page.getNavigationHistory')
      return { index: h.currentIndex, entries: h.entries.map((e) => e.url) }
    } catch {
      return { index: 0, entries: [] }
    } finally {
      await cdp?.detach().catch(() => {})
    }
  }

  async function reload() {
    checkAbort(signal)
    await think(300, 1200)
    await page.reload(navOpts).catch(() => {})
    await think(500, 1600)
    await scroll(between(rng, 1, 2))
    return 'reload'
  }

  /** 뒤로 가서 잠깐 보고 다시 앞으로 온다. */
  async function backAndForth() {
    checkAbort(signal)
    const { index, entries } = await historyIndex()
    const prev = entries[index - 1]
    if (index < 1 || !prev || isBadPage(prev) || !/^https?:/i.test(prev)) return ''
    const here = page.url()
    await page.goBack(navOpts).catch(() => {})
    if (page.url() === here) return ''
    await think(600, 2000)
    await scroll(between(rng, 0, 2))
    await page.goForward(navOpts).catch(() => {})
    await think(400, 1400)
    return 'back-forward'
  }

  async function forward() {
    checkAbort(signal)
    const { index, entries } = await historyIndex()
    const next = entries[index + 1]
    if (!next || isBadPage(next)) return ''
    await think(500, 1800)
    await page.goForward(navOpts).catch(() => {})
    await think(400, 1200)
    return 'forward'
  }

  /** 가끔 새로고침하거나 뒤로 갔다가 앞으로 온다. */
  async function fidget() {
    if (rng() < persona.reloadRate) return reload()
    if (rng() < persona.historyRate) return backAndForth()
    return ''
  }

  async function bailIfJunk() {
    const url = page.url()
    const blocked = isBadPage(url) || (await pageLooksBlocked(page))
    if (!blocked) return false
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
    // 로그인·광고 랜딩은 바로 이탈
    if (!isLoginHref(url) && !isAdHref(url)) await think(400, 1200)
    return true
  }

  async function safeGoto(url, timeout = 30000, note) {
    if (isJunkHref(url) || isAdHref(url)) return false
    try {
      await openUrl(page, url, timeout)
      if (/google\./i.test(page.url())) await dismissGoogleConsent(page)
      if (isBadPage(page.url())) {
        note?.(`연결 · ${siteOf(url)} 접속 실패 (접속 불가)`)
        return false
      }
      return true
    } catch (e) {
      if (e?.name === 'AbortError') throw e
      note?.(`연결 · ${siteOf(url)} 접속 실패 (${netCode(e)})`)
      return false
    }
  }

  /** 모바일 네이버 홈은 가짜 검색창을 눌러야 실제 입력창이 나온다. */
  async function revealSearchBox(box) {
    const loc = page.locator(box).first()
    const fake = page.locator('#MM_SEARCH_FAKE').first()
    const end = Date.now() + 8000
    while (Date.now() < end) {
      checkAbort(signal)
      if (await loc.isVisible().catch(() => false)) return true
      if (await fake.isVisible().catch(() => false)) {
        const handle = await fake.elementHandle({ timeout: 2000 }).catch(() => null)
        if (handle) {
          await revealHandle(page, handle, mobile, signal)
          const r = await handle.boundingBox().catch(() => null)
          if (r) {
            const x = r.x + r.width * (0.3 + rng() * 0.4)
            const y = r.y + r.height * (0.35 + rng() * 0.3)
            if (mobile) await touchTap(page, x, y, signal)
            else await page.mouse.click(x, y).catch(() => {})
          }
          await handle.dispose().catch(() => {})
        }
        await loc.waitFor({ state: 'visible', timeout: 2500 }).catch(() => {})
        continue
      }
      await sleep(250, signal)
    }
    return loc.isVisible().catch(() => false)
  }

  async function typeAndSubmit(engine, box, query) {
    if (!(await revealSearchBox(box))) return false
    const before = page.url()
    await type(box, query)
    const loc = page.locator(box).first()
    const value = await loc.inputValue().catch(() => '')
    if (!sameQuery(value, query)) return false
    await think(200, 700)
    await loc.press('Enter', { timeout: 3000 }).catch(() => {})
    const arrived = (u) => String(u) !== before && searchLanded(engine, String(u), query)
    await page.waitForURL(arrived, { timeout: 15000, waitUntil: 'domcontentloaded' }).catch(() => {})
    if (!arrived(page.url())) return false
    await page.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {})
    if (engine === 'google') await dismissGoogleConsent(page)
    if (await bailIfJunk()) return false
    await think()
    await scroll(between(rng, ...persona.searchBursts))
    return searchLanded(engine, page.url(), query)
  }

  /**
   * 검색은 검색창에 입력해서만 한다.
   * @param {'naver'|'google'|'youtube'} engine
   */
  async function search(engine, query, { mobile = false, note, fromHome = false } = {}) {
    checkAbort(signal)
    let home
    let box
    let results
    if (engine === 'google') {
      home = 'https://www.google.com/?hl=ko'
      box = 'textarea[name="q"], input[name="q"]'
      results = /google\.[a-z.]+\/search/i
    } else if (engine === 'youtube') {
      home = 'https://www.youtube.com/'
      box = 'input#search, input[name="search_query"]'
      results = /youtube\.com\/results/i
    } else if (mobile) {
      home = 'https://m.naver.com/'
      box = '#query, #nx_query'
      results = /search\.naver\.com\/search\.naver/i
    } else {
      home = 'https://www.naver.com/'
      box = '#query, #nx_query'
      results = /search\.naver\.com\/search\.naver/i
    }

    const attempt = async () => {
      try {
        return await typeAndSubmit(engine, box, query)
      } catch (e) {
        if (e?.name === 'AbortError') throw e
        return false
      }
    }

    if (!fromHome && results.test(page.url()) && !isBadPage(page.url()) && onMainSearchTab(engine, page.url()) &&
      await page.locator(box).first().isVisible().catch(() => false)) {
      await think(400, 1400)
      if (await attempt()) return true
    }

    for (let i = 0; i < 2; i++) {
      let here = ''
      try {
        const u = new URL(page.url())
        if (u.pathname === '/' || u.pathname === '') here = u.hostname
      } catch { /* */ }
      if (here === new URL(home).hostname) {
        if (i > 0) await page.reload(navOpts).catch(() => {})
      } else if (!(await safeGoto(home, 30000, note))) {
        return false
      }
      if (engine === 'google') await dismissGoogleConsent(page)
      if (await bailIfJunk()) return false
      if (i === 0) await arrive()
      if (await attempt()) return true
      if (i === 0) note?.(`검색 · ${query} 다시 시도`)
    }
    return false
  }

  return {
    persona,
    page,
    cursor,
    mobile,
    think,
    scroll,
    arrive,
    click,
    type,
    read,
    reload,
    backAndForth,
    forward,
    fidget,
    bailIfJunk,
    safeGoto,
    search,
  }
}
