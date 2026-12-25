// 워밍용 정적 자산 캐시. 프로세스 내 메모리 공유 + 디스크 원자 저장.
// 동시 70세션이 같은 URL을 치면 inflight Promise로 한 번만 받고 나머지는 기다림.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, unlinkSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const MAX_BODY = 32 * 1024 * 1024
/** 메모리 캐시 총량 상한. 넘으면 가장 오래 안 쓴 것부터 버린다(디스크에는 남음). */
const MEM_MAX_BYTES = 256 * 1024 * 1024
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
let memBytes = 0

/** Map 삽입 순서 = 최근 사용 순서. 넣거나 읽을 때마다 맨 뒤로 보낸다. */
function memSet(key, entry) {
  const old = mem.get(key)
  if (old) {
    memBytes -= old.bytes
    mem.delete(key)
  }
  mem.set(key, entry)
  memBytes += entry.bytes
  for (const [k, v] of mem) {
    if (memBytes <= MEM_MAX_BYTES || k === key) break
    mem.delete(k)
    memBytes -= v.bytes
  }
}

function memDelete(key) {
  const old = mem.get(key)
  if (!old) return
  mem.delete(key)
  memBytes -= old.bytes
}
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

const NAVER_HOST = /(?:^|\.)(?:naver\.com|naver\.net|pstatic\.net|navercorp\.com|naver\.me)$/i
const PSTATIC = /(?:^|\.)pstatic\.net$/i
const BEACON_HOST = /^(?:nlog|ntm|lcs|wcs)\./i
const GSTATIC = /(?:^|\.)(?:gstatic\.com|googleapis\.com|googleusercontent\.com|ggpht\.com|ytimg\.com)$/i
const STATIC_PATH = /\.(?:js|mjs|css|wasm|map)(?:$|\?)/i
const STATIC_DIR = /\/(?:static|assets|dist|chunks|js)\//i
/** abort·직행 금지(광고·지도·에디터·페이헬프) */
const BLOCKED = /ad-creative|ader\.naver|\/tveta\/|gfp-display|\.glad\.|\/glad\/|editor-static|map\.pstatic|maps\.pstatic|sstatic\.map|maps3(?:-gl)?\.js|help\.pay\.naver|ncp-search\.pstatic\.net.*shopping|\/shopping-[a-f0-9]+\.js|facebook\.|fbcdn\.|doubleclick|googlesyndication|googleadservices|googletagmanager|google-analytics/i

function parseUrl(url) {
  try {
    const u = new URL(url)
    return { host: u.hostname, path: u.pathname }
  } catch {
    return null
  }
}

export function isNaverRelated(url) {
  const p = parseUrl(url)
  return !!(p && NAVER_HOST.test(p.host))
}

/** 거주지 프록시 필수: HTML · 비콘 · 네이버 1st-party xhr/fetch. CDN·스크립트는 false. */
export function mustProxyNaver(url, resourceType) {
  if (!url || !isNaverRelated(url)) return false
  const t = String(resourceType || '').toLowerCase()
  if (t === 'document' || t === 'websocket' || t === 'eventsource' || t === 'manifest' || t === 'ping') return true
  const p = parseUrl(url)
  if (!p) return true
  if (BEACON_HOST.test(p.host) || /(?:\/lcs\/|wcsstore)/i.test(url)) return true
  if (PSTATIC.test(p.host)) return false
  // 검색 자동완성(…/ac)은 script(JSONP)로 와도 사용자 요청이다. 막으면 목록이 안 뜬다.
  if (/\/ac$/.test(p.path)) return true
  return t === 'xhr' || t === 'fetch'
}

function isPublicStatic(host, path, resourceType) {
  const t = String(resourceType || '').toLowerCase()
  if (PSTATIC.test(host)) return t === 'script' || t === 'other' || STATIC_PATH.test(path)
  if (GSTATIC.test(host)) return t === 'script' || STATIC_PATH.test(path) || STATIC_DIR.test(path)
  if (t === 'script') return !NAVER_HOST.test(host) || STATIC_DIR.test(path) || STATIC_PATH.test(path)
  return false
}

/** Node 직행: 비네이버 전부 + pstatic + 네이버 공개 정적. 비콘·BLOCKED 제외. */
export function canDirectFetch(url) {
  if (!url || !/^https?:/i.test(url)) return false
  const p = parseUrl(url)
  if (!p || BLOCKED.test(p.host + url)) return false
  if (BEACON_HOST.test(p.host) || /(?:\/lcs\/|wcsstore)/i.test(url)) return false
  if (!NAVER_HOST.test(p.host)) return true
  if (PSTATIC.test(p.host)) return true
  if (/\/(?:graphql|nidlogin|signin)\b/i.test(p.path)) return false
  return STATIC_PATH.test(p.path) || STATIC_DIR.test(p.path)
}

const PASS_HEADERS = [
  'user-agent',
  'accept',
  'accept-language',
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'sec-ch-ua-platform',
  'sec-ch-ua-platform-version',
]

export function passthroughHeaders(headers = {}) {
  const src = {}
  for (const [k, v] of Object.entries(headers || {})) {
    if (v) src[String(k).toLowerCase()] = v
  }
  const out = {}
  for (const k of PASS_HEADERS) {
    if (src[k]) out[k] = src[k]
  }
  if (!out.accept) out.accept = '*/*'
  return out
}

/** 브라우저 프록시 우회. 실패 시 null. */
export async function fetchAssetDirect(url, timeoutMs = 45000, headers = {}) {
  if (!canDirectFetch(url)) return null
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: ac.signal,
      headers: passthroughHeaders(headers),
    })
    if (!(res.status >= 200 && res.status < 400)) return null
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length || buf.length > MAX_BODY) return null
    return { body: buf, contentType: res.headers.get('content-type') || 'application/octet-stream' }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 공개 CDN/스크립트만 캐시. HTML·비콘·xhr/fetch 금지. */
export function shouldCacheAsset(url, resourceType) {
  if (!url || !/^https?:/i.test(url) || mustProxyNaver(url, resourceType)) return false
  const t = String(resourceType || '').toLowerCase()
  if (
    t === 'document' || t === 'websocket' || t === 'eventsource' || t === 'manifest' ||
    t === 'ping' || t === 'xhr' || t === 'fetch' ||
    t === 'image' || t === 'media' || t === 'font' || t === 'stylesheet'
  ) return false
  const p = parseUrl(url)
  if (!p || BLOCKED.test(p.host + url) || BEACON_HOST.test(p.host)) return false
  return isPublicStatic(p.host, p.path, t)
}

function ensureDir(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
}

function fresh(savedAt) {
  return savedAt && Date.now() - Number(savedAt) <= CACHE_TTL_MS
}

async function readDisk(url) {
  const { bin, meta } = pathsFor(url)
  try {
    const m = JSON.parse(await readFile(meta, 'utf8'))
    if (!fresh(m?.savedAt)) return null
    const body = await readFile(bin)
    if (!body.length) return null
    const hit = {
      body,
      contentType: m.contentType || 'application/octet-stream',
      savedAt: Number(m.savedAt),
      bytes: body.length,
    }
    memSet(url, hit)
    return hit
  } catch {
    return null
  }
}

function writeDisk(url, body, contentType) {
  const { dir, bin, meta, partial } = pathsFor(url)
  ensureDir(dir)
  const savedAt = Date.now()
  const isNew = !existsSync(bin)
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
  if (isNew && diskStats) {
    diskStats.files++
    diskStats.bytes += body.length
  }
  return savedAt
}

/**
 * get — 메모리 먼저, 없으면 디스크(비동기라 다른 세션을 막지 않음).
 * @returns {Promise<null | { body: Buffer, contentType: string, bytes: number }>}
 */
export async function cacheGet(url) {
  const key = normalizeCacheUrl(url)
  const m = mem.get(key)
  if (m && fresh(m.savedAt)) {
    memSet(key, m) // 최근 사용으로 갱신
    return { body: m.body, contentType: m.contentType, bytes: m.bytes }
  }
  if (m) memDelete(key)
  const d = await readDisk(key)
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
  memSet(key, {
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
  const hit = await cacheGet(key)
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
      return await cacheGet(key)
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

/** 디스크 파일 수·용량. 폴더 스캔은 처음 한 번(또는 fresh=true)만, 이후엔 cachePut 이 늘려 준다. */
let diskStats = null
let diskScanAt = 0
const DISK_RESCAN_MS = 10 * 60 * 1000

function scanDisk() {
  let files = 0
  let bytes = 0
  try {
    for (const name of readdirSync(assetCacheDir())) {
      if (!name.endsWith('.bin')) continue
      files++
      try { bytes += statSync(join(assetCacheDir(), name)).size } catch { /* */ }
    }
  } catch { /* */ }
  diskScanAt = Date.now()
  return { files, bytes }
}

export function cacheStats({ fresh: force = false } = {}) {
  if (force || !diskStats || Date.now() - diskScanAt > DISK_RESCAN_MS) diskStats = scanDisk()
  return { ...diskStats, mem: mem.size, memBytes, inflight: inflight.size }
}

async function extractTgzToCache(tgzPath, destDir) {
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
    const before = cacheStats({ fresh: true })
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
      const after = cacheStats({ fresh: true })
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
