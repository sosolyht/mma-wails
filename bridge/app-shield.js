// 전화·길찾기 앱 스키마(tel:, nmap: …)가 크롬 "앱 선택" 창을 띄우지 못하게 막는다.
// href는 그대로 두고 preventDefault만 한다.

export async function blockAppLaunches(page) {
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
  const TAP = '[data-nlog-area*="call"],[data-for-biz-catcher*="callSource"],[data-nlog-area="map_btp.way"],[data-nlog-area*="route"]'
  document.addEventListener(
    'click',
    (e) => {
      const t = e.target
      const a = t?.closest?.('a')
      const h = a?.getAttribute('href') || ''
      if (bad(h) || t?.closest?.(TAP)) e.preventDefault()
    },
    true,
  )
  const rawOpen = window.open
  window.open = (url, ...rest) => {
    const u = String(url || '')
    if (bad(u)) return null
    return rawOpen.call(window, url, ...rest)
  }
  try {
    window.navigation?.addEventListener('navigate', (e) => {
      if (bad(e.destination?.url) && e.cancelable) e.preventDefault()
    })
  } catch { /* */ }
}

export async function disarmAllAppHrefs(page) {
  return page.evaluate(appShield, [APP_HREF_RE.source, APP_URL_RE.source]).catch(() => {})
}

export async function installAppShield(page) {
  await page.addInitScript(appShield, [APP_HREF_RE.source, APP_URL_RE.source]).catch(() => {})
}

export async function placeTapHandle(page, kind) {
  const handle = await page.evaluateHandle((k) => {
    const callSels = [
      'a[href^="tel:"]',
      'a[data-nlog-area*="call"]',
      'a[data-for-biz-catcher*="callSource"]',
    ]
    const waySels = [
      'a[data-nlog-area="map_btp.way"]',
      'a[data-nlog-area*="route"]',
      'a[data-nlog-area*="way"]',
      'a[href*="launchApp/route"]',
      'a[href*="nmap.place.naver.com"]',
    ]
    for (const sel of k === 'call' ? callSels : waySels) {
      const el = document.querySelector(sel)
      if (!el) continue
      const hit = el.closest?.('a') || el
      hit.scrollIntoView({ block: 'center', inline: 'nearest' })
      return hit
    }
    return null
  }, kind).catch(() => null)
  const el = handle?.asElement?.()
  if (!el) {
    await handle?.dispose?.().catch(() => {})
    return null
  }
  return el
}
