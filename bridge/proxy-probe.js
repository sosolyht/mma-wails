// 프록시로 실제 요청을 한 번 보내 어느 IP·나라로 나가는지 본다. HTTP 프록시만 된다.
import http from 'node:http'

const ENDPOINTS = [
  {
    host: 'ip-api.com',
    path: '/json/?fields=status,message,country,countryCode,city,timezone,query,lat,lon',
    read: (j) => (j.status === 'success' ? {
      ip: j.query, countryCode: j.countryCode, country: j.country, city: j.city, timezone: j.timezone,
      lat: Number(j.lat), lon: Number(j.lon),
    } : null),
  },
  {
    host: 'ipinfo.io',
    path: '/json',
    read: (j) => {
      if (!j.ip) return null
      const [lat, lon] = String(j.loc || '').split(',').map(Number)
      return { ip: j.ip, countryCode: j.country, country: j.country, city: j.city, timezone: j.timezone, lat, lon }
    },
  },
]

function once(proxy, ep, timeoutMs) {
  return new Promise((resolve, reject) => {
    const headers = { Host: ep.host, Accept: 'application/json', Connection: 'close' }
    if (proxy.username) {
      const auth = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
      headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(auth).toString('base64')
    }
    const req = http.request(
      { host: proxy.hostname, port: Number(proxy.port) || 80, method: 'GET', path: `http://${ep.host}${ep.path}`, headers, timeout: timeoutMs },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (body += c))
        res.on('end', () => {
          if (res.statusCode === 407) return reject(new Error('407 프록시 인증 실패'))
          try {
            const got = ep.read(JSON.parse(body))
            got ? resolve(got) : reject(new Error(`응답을 읽을 수 없습니다 (HTTP ${res.statusCode})`))
          } catch {
            reject(new Error(`응답을 읽을 수 없습니다 (HTTP ${res.statusCode})`))
          }
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end()
  })
}

/** 앱이 확인해 줄 수 있는 프록시인가 */
export const canProbe = (proxyUrl) => {
  try {
    return new URL(proxyUrl).protocol === 'http:'
  } catch {
    return false
  }
}

export function geoNear(geo, rng) {
  const rawLat = geo?.lat ?? geo?.latitude
  const rawLon = geo?.lon ?? geo?.lng ?? geo?.longitude
  if (rawLat == null || rawLon == null || rawLat === '' || rawLon === '') return null
  const lat = Number(rawLat)
  const lon = Number(rawLon)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const roll = typeof rng === 'function' ? rng : Math.random
  const jitter = (n) => n + (roll() - 0.5) * 0.04
  return {
    latitude: jitter(lat),
    longitude: jitter(lon),
    accuracy: 25 + roll() * 90,
  }
}

/** SDK 프록시 확인 결과에는 좌표가 없어, 출구 IP로 따로 찾는다. */
export async function coordsOf(ip, timeoutMs = 5000) {
  if (!ip) return null
  const sources = [
    [`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,lat,lon`, (j) => (j.status === 'success' ? [j.lat, j.lon] : [])],
    [`https://ipinfo.io/${encodeURIComponent(ip)}/json`, (j) => String(j.loc || '').split(',')],
  ]
  for (const [url, read] of sources) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) continue
      const [lat, lon] = read(await res.json())
      if (lat === '' || lon === '' || lat == null || lon == null) continue
      if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))) return { lat: Number(lat), lon: Number(lon) }
    } catch { /* next source */ }
  }
  return null
}

export async function probeProxyExit(proxyUrl, timeoutMs = 12000) {
  let proxy
  try {
    proxy = new URL(proxyUrl)
  } catch {
    return { ok: false, error: '프록시 주소 형식이 맞지 않습니다' }
  }
  if (proxy.protocol !== 'http:') return { ok: false, error: '이 종류의 프록시는 확인할 수 없습니다 (HTTP 프록시만 가능)' }
  let last = ''
  for (const ep of ENDPOINTS) {
    const t0 = Date.now()
    try {
      const geo = await once(proxy, ep, timeoutMs)
      return { ok: true, latencyMs: Date.now() - t0, geo }
    } catch (e) {
      last = String(e?.code || e?.message || e)
      if (/407/.test(last)) break
    }
  }
  return { ok: false, error: last || '응답이 없습니다' }
}
