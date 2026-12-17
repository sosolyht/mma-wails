// 워밍용 정적 자산 캐시. 프로세스 내 메모리 공유 + 디스크 원자 저장.
// 동시 70세션이 같은 URL을 치면 inflight Promise로 한 번만 받고 나머지는 기다림.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const MAX_BODY = 32 * 1024 * 1024
export const REMOTE_CACHE_URL = 'https://delivision.co.kr/mma/releases/asset-cache.tgz'

/** 쿼리·해시는 키에서 제거 (같은 해시 파일명 hit율↑). */
export function normalizeCacheUrl(url) {
  try {
    const u = new URL(String(url))
    return u.origin + u.pathname
  } catch {
    return String(url || '').split('#')[0].split('?')[0]
  }
}

/** @type {Map<string, { body: Buffer, contentType: string, savedAt: number, bytes: number }>} */
const mem = new Map()
/** @type {Map<string, Promise<{ body: Buffer, contentType: string, bytes: number } | null>>} */
const inflight = new Map()

/** @type {Promise<{ files: number, bytes: number, mem: number, inflight: number }> | null} */
let seedPromise = null

function appDataMma() {
  const base = process.env.APPDATA || process.env.HOME || process.cwd()
  return join(base, process.env.APPDATA ? 'mma' : '.mma')
}

export function assetCacheDir() {
  return join(appDataMma(), 'asset-cache')
}

function keyOf(url) {
  return createHash('sha256').update(normalizeCacheUrl(url)).digest('hex')
}

function pathsFor(url) {
  const dir = assetCacheDir()
  const key = keyOf(url)
  return {
    dir,
    key,
    bin: join(dir, `${key}.bin`),
    meta: join(dir, `${key}.json`),
    partial: join(dir, `${key}.bin.part`),
  }
}

/** 네이버·pstatic 계열. */
export function isNaverRelated(url) {
  try {
    const h = new URL(url).hostname
    return /(?:^|\.)(?:naver\.com|naver\.net|pstatic\.net|navercorp\.com|naver\.me)$/i.test(h)
  } catch {
    return false
  }
}

/**
 * 거주지 프록시 필수(마케팅 신호).
 * HTML 문서 · nlog/ntm/lcs/wcs · 네이버 1st-party XHR/fetch(쿠키 API).
 * pstatic CDN·일반 스크립트는 false → 직행.
 */
export function mustProxyNaver(url, resourceType) {
  if (!url || !isNaverRelated(url)) return false
  const t = String(resourceType || '').toLowerCase()
  if (t === 'document' || t === 'websocket' || t === 'eventsource' || t === 'manifest') return true
  if (t === 'ping') return true
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {
    return true
  }
  if (/^(?:nlog|ntm|lcs|wcs)\./i.test(host) || /(?:\/lcs\/|wcsstore)/i.test(url)) return true
  // CDN은 쿠키 API 아님
  if (/(?:^|\.)pstatic\.net$/i.test(host)) return false
  if (t === 'xhr' || t === 'fetch') return true
  return false
}

/**
 * Node 직행 가능 여부.
 * 마케팅 mustProxy 제외 — 비네이버 전부 + pstatic + 네이버 공개 정적(js/css/wasm).
 */
export function canDirectFetch(url) {
  if (!url || !/^https?:/i.test(url)) return false
  let host = ''
  let path = ''
  try {
    const u = new URL(url)
    host = u.hostname
    path = u.pathname
  } catch {
    return false
  }
  if (/ad-creative|ader\.naver|\/tveta\/|gfp-display|editor-static|map\.pstatic|maps\.pstatic|sstatic\.map|help\.pay\.naver/i.test(host + url)) {
    return false
  }
  if (/(?:^|\.)(?:nlog|ntm|lcs|wcs)\./i.test(host) || /(?:\/lcs\/|wcsstore)/i.test(url)) return false
  // 네이버 제외는 확장자 무관 직행 (구글 xjs·gstatic 검색 번들 포함)
  if (!isNaverRelated(url)) return true
  if (/(?:^|\.)pstatic\.net$/i.test(host)) return true
  // 네이버 1st-party 공개 정적만 (HTML/API 경로 제외)
  if (/\/(?:graphql|nidlogin|signin)\b/i.test(path + url)) return false
  return (
    /\.(?:js|mjs|css|wasm|map)(?:$|\?)/i.test(path) ||
    /\/(?:static|assets|dist|chunks|js)\//i.test(path) ||
    /\/js\//i.test(path)
  )
}

/** 브라우저 프록시 우회. 실패 시 null. */
export async function fetchAssetDirect(url, timeoutMs = 45000) {
  if (!canDirectFetch(url)) return null
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: ac.signal,
      headers: {
        accept: '*/*',
        'user-agent': 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
      },
    })
    if (!(res.status >= 200 && res.status < 400)) return null
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length || buf.length > MAX_BODY) return null
    const contentType = res.headers.get('content-type') || 'application/octet-stream'
    return { body: buf, contentType }
  } catch {
    return null
  } finally {
    clearTimeout(t)
  }
}

/** 공개 정적만 캐시. HTML·비콘·쿠키 API·xhr/fetch 는 절대 캐시 안 함. */
export function shouldCacheAsset(url, resourceType) {
  if (!url || !/^https?:/i.test(url)) return false
  if (mustProxyNaver(url, resourceType)) return false
  const t = String(resourceType || '').toLowerCase()
  if (t === 'document' || t === 'websocket' || t === 'eventsource' || t === 'manifest' || t === 'ping') return false
  if (t === 'xhr' || t === 'fetch') return false
  if (t === 'image' || t === 'media' || t === 'font' || t === 'stylesheet') return false

  let host = ''
  let path = ''
  try {
    const u = new URL(url)
    host = u.hostname
    path = u.pathname
  } catch {
    return false
  }

  if (/ad-creative\.pstatic\.net|facebook\.|fbcdn\.|doubleclick|googlesyndication|googleadservices|googletagmanager|google-analytics|ader\.naver|\/tveta\/|gfp-display|\.glad\.|\/glad\/|map\.pstatic\.net|maps\.pstatic\.net|sstatic\.map|maps3(?:-gl)?\.js|editor-static\.pstatic\.net|ncp-search\.pstatic\.net.*shopping|\/shopping-[a-f0-9]+\.js/i.test(host + url)) {
    return false
  }
  if (/(?:^|\.)(?:nlog|ntm|lcs|wcs)\./i.test(host)) return false

  // 공개 CDN·스크립트만
  if (/(?:^|\.)pstatic\.net$/i.test(host)) {
    return t === 'script' || t === 'other' || /\.(?:js|mjs|css|wasm|map)(?:$|\?)/i.test(path)
  }
  if (/(?:^|\.)(?:gstatic\.com|googleapis\.com|googleusercontent\.com|ggpht\.com|ytimg\.com)$/i.test(host)) {
    return t === 'script' || /\.(?:js|mjs|css|wasm|map)(?:$|\?)/i.test(path) || /\/static\/|\/assets\//i.test(path)
  }
  if (t === 'script' && !isNaverRelated(url)) return true
  if (t === 'script' && /\/(?:static|assets|dist|chunks|js)\//i.test(path)) return true
  return false
}

function ensureDir(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
}

function fresh(savedAt) {
  return savedAt && Date.now() - Number(savedAt) <= CACHE_TTL_MS
}

function readDisk(url) {
  const { bin, meta } = pathsFor(url)
  if (!existsSync(bin) || !existsSync(meta)) return null
  try {
    const m = JSON.parse(readFileSync(meta, 'utf8'))
    if (!fresh(m?.savedAt)) return null
    const body = readFileSync(bin)
    if (!body.length) return null
    const hit = {
      body,
      contentType: m.contentType || 'application/octet-stream',
      savedAt: Number(m.savedAt),
      bytes: body.length,
    }
    mem.set(url, hit)
    return hit
  } catch {
    return null
  }
}

function writeDisk(url, body, contentType) {
  const { dir, bin, meta, partial } = pathsFor(url)
  ensureDir(dir)
  const savedAt = Date.now()
  writeFileSync(partial, body)
  renameSync(partial, bin)
  const metaTmp = meta + '.part'
  writeFileSync(metaTmp, JSON.stringify({
    url,
    contentType: contentType || 'application/octet-stream',
    savedAt,
    bytes: body.length,
  }))
  renameSync(metaTmp, meta)
  return savedAt
}

/**
 * 동기 get — 메모리 먼저, 없으면 디스크. 동시 세션이 바로 조회.
 * @returns {null | { body: Buffer, contentType: string, bytes: number }}
 */
export function cacheGet(url) {
  const key = normalizeCacheUrl(url)
  const m = mem.get(key)
  if (m && fresh(m.savedAt)) return { body: m.body, contentType: m.contentType, bytes: m.bytes }
  if (m) mem.delete(key)
  const d = readDisk(key)
  return d ? { body: d.body, contentType: d.contentType, bytes: d.bytes } : null
}

export function cachePut(url, body, contentType) {
  if (!body || !body.length || body.length > MAX_BODY) return
  const key = normalizeCacheUrl(url)
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
  let savedAt = Date.now()
  try {
    savedAt = writeDisk(key, buf, contentType)
  } catch { /* disk 실패해도 메모리는 공유 */ }
  mem.set(key, {
    body: buf,
    contentType: contentType || 'application/octet-stream',
    savedAt,
    bytes: buf.length,
  })
}

/**
 * miss일 때 fetchFn을 한 번만 실행. 다른 세션은 같은 Promise를 await.
 * @param {string} url
 * @param {() => Promise<{ body: Buffer, contentType: string } | null>} fetchFn
 */
export async function cacheGetOrLoad(url, fetchFn) {
  const key = normalizeCacheUrl(url)
  const hit = cacheGet(key)
  if (hit) return { ...hit, source: 'cache' }

  const waiting = inflight.get(key)
  if (waiting) {
    const shared = await waiting
    return shared ? { ...shared, source: 'peer' } : null
  }

  const p = (async () => {
    try {
      const got = await fetchFn()
      if (!got?.body?.length) return null
      cachePut(key, got.body, got.contentType)
      return cacheGet(key)
    } catch {
      return null
    } finally {
      inflight.delete(key)
    }
  })()
  inflight.set(key, p)
  const loaded = await p
  return loaded ? { ...loaded, source: 'network' } : null
}

export function cacheStats() {
  let files = 0
  let bytes = 0
  const dir = assetCacheDir()
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.bin')) continue
      files++
      try { bytes += statSync(join(dir, name)).size } catch { /* */ }
    }
  } catch { /* */ }
  return { files, bytes, mem: mem.size, inflight: inflight.size }
}

/** @deprecated openAssetCache 호환 */
export function openAssetCache() {
  return {
    get: cacheGet,
    put: cachePut,
    getOrLoad: cacheGetOrLoad,
    stats: cacheStats,
  }
}

// --- 서버 시드: asset-cache.tgz (meta+bin 플랫) ---

async function extractTgzToCache(tgzPath, destDir) {
  // 간단한 tar.gz: Node zlib gunzip 후 tar 파싱은 무거움 → PowerShell/tar 사용
  const { spawn } = await import('node:child_process')
  ensureDir(destDir)
  await new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xzf', tgzPath, '-C', destDir], { windowsHide: true })
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exit ${code}`))))
  })
}

/**
 * 캐시가 비었을 때만 서버 시드를 받아 채움. 동시 워밍은 같은 Promise를 공유.
 * @param {(msg: string, fail?: boolean) => void} [note]
 */
export async function ensureRemoteAssetCache(note) {
  if (seedPromise) return seedPromise
  seedPromise = (async () => {
    const dir = assetCacheDir()
    ensureDir(dir)
    const before = cacheStats()
    if (before.files >= 20) {
      note?.(`정적 캐시 · 로컬 ${before.files}파일 유지`, false)
      return before
    }
    note?.('정적 캐시 · 서버 시드 받는 중…', false)
    const tmp = join(appDataMma(), 'asset-cache-seed.tgz')
    try {
      const res = await fetch(REMOTE_CACHE_URL, { headers: { 'Cache-Control': 'no-cache' } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const buf = Buffer.from(await res.arrayBuffer())
      writeFileSync(tmp, buf)
      await extractTgzToCache(tmp, dir)
      try { unlinkSync(tmp) } catch { /* */ }
      const after = cacheStats()
      note?.(`정적 캐시 · 시드 완료 ${after.files}파일 (${(after.bytes / (1024 * 1024)).toFixed(1)} MB)`, false)
      return after
    } catch (e) {
      note?.(`정적 캐시 · 시드 생략 (${e?.message || e})`, false)
      try { unlinkSync(tmp) } catch { /* */ }
      return cacheStats()
    }
  })()
  return seedPromise
}
