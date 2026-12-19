// 워밍 중 네트워크 라우팅: 광고·지도 차단, 정적 자원은 캐시/직행, 마케팅 비콘만 프록시.
import {
  cacheGetOrLoad,
  cacheStats,
  fetchAssetDirect,
  mustProxyNaver,
  shouldCacheAsset,
} from './asset-cache.js'

// ABORT — 광고·지도·에디터·쇼핑·페북/GTM·페이헬프. 비콘(nlog 등)은 프록시로 통과.
export function isTrackerUrl(url) {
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
export async function installWarmRoutes(page, { allowImages, traffic }) {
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
