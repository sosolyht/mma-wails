import { browserPid, osTypeAddress } from './os-click.js'

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function siteOf(url) {
  try {
    const parts = new URL(url).hostname.split('.')
    const tail = parts.slice(-2).join('.')
    if (parts.length > 2 && /^(co|or|go|ne|ac|com)\.[a-z]{2}$/.test(tail)) return parts.slice(-3).join('.')
    return tail
  } catch {
    return ''
  }
}

const pids = new WeakMap()

async function pidOf(page, pid) {
  if (pid) return pid
  const context = page.context()
  if (!pids.has(context)) {
    const found = await browserPid(context)
    if (!found) return 0
    pids.set(context, found)
  }
  return pids.get(context)
}

const typists = new WeakMap()

export function setAddressTypist(page, persona) {
  typists.set(page, persona)
}

/** 사람이 주소창에 치는 모양: 스킴·끝 슬래시를 빼고 한글은 그대로. */
export function addressText(url) {
  let text = String(url).replace(/^https:\/\//i, '')
  if (/^[^/?]+\/$/.test(text)) text = text.slice(0, -1)
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      const plain = decodeURIComponent(run)
      return /^[가-힣 ]+$/.test(plain) ? plain : run
    } catch {
      return run
    }
  })
}

function addressDelay(page, length) {
  const p = typists.get(page)
  let lo = p?.typeDelayMin ?? 90
  let hi = p?.typeDelayMax ?? 240
  // 긴 주소는 창을 너무 오래 붙잡지 않게 조금 줄인다.
  const scale = Math.min(1, 8000 / Math.max(1, length * ((lo + hi) / 2 + 60)))
  lo = Math.max(40, Math.round(lo * scale))
  hi = Math.max(lo + 20, Math.round(hi * scale))
  return [lo, hi]
}

/** 주소창에 실제 키로 입력해 연다. Playwright page.goto는 쓰지 않는다. */
export async function openUrl(page, url, timeout = 30000, pid) {
  const want = siteOf(url)
  const target = await pidOf(page, pid)
  const typed = addressText(url)
  const delay = addressDelay(page, typed.length)
  let reason = 'timeout'
  for (let attempt = 0; attempt < 3; attempt++) {
    let started = false
    let committed = false
    const onRequest = (req) => {
      try {
        if (req.isNavigationRequest() && req.frame() === page.mainFrame()) started = true
      } catch { /* */ }
    }
    const onNav = (frame) => {
      if (started && frame === page.mainFrame()) committed = true
    }
    page.on('request', onRequest)
    page.on('framenavigated', onNav)
    try {
      await page.bringToFront().catch(() => {})
      const sent = await osTypeAddress(target, typed, delay)
      if (sent !== 'ok') {
        reason = sent || 'unknown'
        if (reason === 'no-pid' || reason === 'unsupported') break
        await sleep(400)
        continue
      }
      const begin = Date.now()
      const end = begin + timeout
      while (!committed && Date.now() < end) {
        if (!started && Date.now() - begin > 4000) break
        await sleep(100)
      }
      if (!committed) {
        reason = started ? 'load-timeout' : 'no-navigation'
        if (started) break
        continue
      }
      await page.waitForLoadState('domcontentloaded', { timeout: Math.max(1000, end - Date.now()) }).catch(() => {})
      const landed = page.url() || ''
      if (/^chrome-error:/i.test(landed) || siteOf(landed) === want) return
      reason = `wrong-page ${landed.slice(0, 60)}`
    } finally {
      page.off('request', onRequest)
      page.off('framenavigated', onNav)
    }
  }
  throw new Error(`주소 이동 실패 (${reason}): ${url}`)
}
