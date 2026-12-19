// 전화·길찾기 앱 스키마(tel:, nmap: …)가 크롬 "앱 선택" 창을 띄우지 못하게 막는다.

// 네이버맵/전화 앱 스키마·런치 URL은 Chromium "앱 선택" 모달 → 자동화 정지. 네트워크·스키마 모두 차단.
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
  // 앱 스키마로 보낼 수 있는 링크만 골라 훑는다. 예전엔 모든 a[href]를 매번 돌았음.
  const SEL = 'a[href^="tel:" i],a[href^="sms:" i],a[href^="mailto:" i],a[href^="intent:" i],a[href^="nmap:" i],a[href^="navermaps:" i],a[href^="market:" i],a[href^="ispmobile:" i],a[href*="launchApp"],a[href*="nmap.place.naver.com"]'
  const rewrite = () => {
    let n = 0
    for (const a of document.querySelectorAll(SEL)) {
      const h = a.getAttribute('href') || ''
      if (h === '#' || !bad(h)) continue
      if (!a.dataset.mmaOrigHref) a.dataset.mmaOrigHref = h
      a.setAttribute('href', '#')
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
    // DOM 변경이 몰려도 프레임당 한 번만 다시 훑는다
    let queued = false
    new MutationObserver(() => {
      if (queued) return
      queued = true
      requestAnimationFrame(() => {
        queued = false
        rewrite()
      })
    }).observe(document, { // init script 시점엔 documentElement 가 아직 없다
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['href'],
    })
  }
  return rewrite()
}

export async function disarmAllAppHrefs(page) {
  return page.evaluate(appShield, [APP_HREF_RE.source, APP_URL_RE.source]).catch(() => 0)
}

/** 이후 모든 페이지 이동에도 방어막을 먼저 깐다. */
export async function installAppShield(page) {
  await page.addInitScript(appShield, [APP_HREF_RE.source, APP_URL_RE.source]).catch(() => {})
}

/** 전화/길찾기 버튼을 data-mma-tap 으로 마킹(disarm 후에도 클릭 가능). */
export async function markPlaceTap(page, kind) {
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
