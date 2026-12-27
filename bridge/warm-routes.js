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

const optionalTypes = ['image', 'media', 'font', 'stylesheet']
const defaultBlocked = ['image', 'media', 'font']

export async function installWarmRoutes(page, { allowImages, traffic, blockedTypes, debug, viaProxy }) {
  const selected = Array.isArray(blockedTypes) ? blockedTypes : allowImages ? [] : defaultBlocked
  const blocked = new Set(optionalTypes.filter((type) => selected.includes(type)))
  const blocksType = (type) => blocked.has(type)
  const aborted = new WeakSet()
  let cacheHits = 0
  let cachePeers = 0
  let cacheNetwork = 0

  const abort = async (route, reason) => {
    const req = route.request()
    aborted.add(req)
    await route.abort().catch(() => {})
    if (debug) {
      try {
        debug({ type: req.resourceType(), origin: new URL(req.url()).origin, reason })
      } catch { /* 진단 실패는 요청 처리 결과를 바꾸지 않는다. */ }
    }
  }
  const fail = (route, heavy) => heavy ? abort(route, 'asset_error') : route.continue().catch(() => {})
  const fulfill = (route, url, body, contentType, heavy) => {
    traffic?.markLocal?.(url)
    return route.fulfill({
      status: 200,
      contentType,
      body,
      headers: {
        'content-type': contentType,
        'cache-control': 'public, max-age=86400',
      },
    }).catch(() => fail(route, heavy))
  }

  await page.route('**/*', async (route) => {
    const req = route.request()
    const t = req.resourceType()
    const url = req.url()
    if (isTrackerUrl(url)) return abort(route, 'url_policy')
    if (blocksType(t)) {
      // nlog/ntm/lcs/wcs 비콘(gif 등)은 유입 지표용 — 이미지 절약 대상에서 제외
      if ((t === 'image' || t === 'media') && mustProxyNaver(url, t)) {
        return route.continue().catch(() => {})
      }
      return abort(route, 'resource_policy')
    }
    if (t === 'stylesheet') return route.continue().catch(() => {})
    const method = req.method()
    if (viaProxy || (method !== 'GET' && method !== 'HEAD') || mustProxyNaver(url, t)) {
      return route.continue().catch(() => {})
    }

    const heavy = isHeavyType(t, url)
    try {
      if (shouldCacheAsset(url, t)) {
        const hdrs = req.headers()
        const got = await cacheGetOrLoad(url, async () => {
          const direct = await fetchAssetDirect(url, 45000, hdrs)
          if (!direct?.body?.length) return null
          traffic?.addDirect?.(direct.body.length)
          return direct
        })
        if (!got) return fail(route, heavy)
        if (got.source === 'cache') cacheHits++
        else if (got.source === 'peer') cachePeers++
        else cacheNetwork++
        if (got.source === 'cache' || got.source === 'peer') traffic?.addCache?.(got.bytes)
        return fulfill(route, url, got.body, got.contentType, heavy)
      }

      const direct = await fetchAssetDirect(url, 45000, req.headers())
      if (!direct?.body?.length) return fail(route, heavy)
      traffic?.addDirect?.(direct.body.length)
      cacheNetwork++
      return fulfill(route, url, direct.body, direct.contentType, heavy)
    } catch {
      return fail(route, heavy)
    }
  }).catch(() => {})

  return {
    blocksType,
    wasBlocked: (req) => aborted.has(req),
    cacheNote: () => {
      const s = cacheStats()
      return { cacheHits, cachePeers, cacheNetwork, diskFiles: s.files, diskBytes: s.bytes, mem: s.mem }
    },
  }
}
