// human-test 프로필로 짧은 워밍 스모크 (프록시 없음, headed)
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { AntiDetectBrowser, defaultCacheDir, listProfileEntries } from 'anti-detect-browser'
import { dirOf, entryOf, proxyOf, proxyOptions, readSettings } from './files.js'
import { warm } from './warm.js'

function loadKey() {
  const dirs = [
    process.cwd(),
    join(process.cwd(), '..'),
    process.env.APPDATA && join(process.env.APPDATA, 'mma'),
  ].filter(Boolean)
  for (const dir of dirs) {
    const envPath = join(dir, '.env')
    if (!existsSync(envPath)) continue
    for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*ANTIBROW_API_KEY\s*=\s*(.*)$/)
      if (!m) continue
      let v = m[1].trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
      if (v) return v
    }
  }
  const cred = join(process.env.APPDATA || '', 'mma', 'credentials.json')
  if (existsSync(cred)) {
    try {
      const j = JSON.parse(readFileSync(cred, 'utf8'))
      const v = j.antibrowApiKey || j.ANTIBROW_API_KEY || j.apiKey
      if (v) return String(v)
    } catch { /* */ }
  }
  return process.env.ANTIBROW_API_KEY || ''
}

const sessions = new Map()
let sdk

function browserFor(key) {
  if (!sdk) sdk = new AntiDetectBrowser({ key, telemetry: false })
  return sdk
}

async function start({ profile, headless, key }) {
  if (sessions.has(profile)) return {}
  dirOf(profile)
  const entry = entryOf(profile)
  const proxy = proxyOf(entry)
  const settings = entry ? readSettings(entry.dir) : {}
  const result = await browserFor(key).launch({
    profile,
    label: profile,
    headless: !!headless,
    userDataDir: entry?.dir,
    sync: false,
    ...proxyOptions(proxy),
    canvasNoise: settings.canvasNoise === false ? false : undefined,
    followExitLanguage: settings.followExitLanguage ? true : undefined,
    restoreTabs: false,
  })
  const s = { result, startTime: Math.floor(Date.now() / 1000), proxy, paused: false }
  sessions.set(profile, s)
  result.context.on('close', () => {
    if (sessions.get(profile) === s) sessions.delete(profile)
  })
  return {}
}

async function stop({ profile }) {
  const s = sessions.get(profile)
  if (!s) return {}
  sessions.delete(profile)
  await s.result.browser.close().catch(() => {})
  return {}
}

const profile = 'human-test'
const entry = listProfileEntries(defaultCacheDir()).find((e) => e.name === profile)
if (!entry) {
  console.error('프로필 없음:', profile)
  process.exit(1)
}

const key = loadKey()
if (!key) {
  console.error('ANTIBROW_API_KEY 없음')
  process.exit(1)
}

const region = {
  name: 'human-test',
  keywords: ['일산도어락'],
  targetGdids: ['2059685469'],
  warm: {
    minutesMin: 1,
    minutesMax: 1,
    wanderRatio: 0.7,
    stayMin: 5,
    stayMax: 10,
    images: false, // CSS·이미지 등 abort 확인
  },
}

console.log('smoke start', profile, '(proxy none, headed)')
const ac = new AbortController()
const t = setTimeout(() => {
  console.log('smoke timeout → abort')
  ac.abort()
}, 3 * 60 * 1000)

try {
  const result = await warm(
    { profile, key, headless: false, region },
    {
      sessions,
      start,
      stop,
      signal: ac.signal,
      note: (message, fail) => console.log(fail ? 'FAIL' : 'note', message),
    },
  )
  console.log('smoke done', {
    lastResult: result.lastResult,
    seconds: result.seconds,
    actions: result.actions?.length,
  })
} catch (e) {
  console.error('smoke error', e?.name || '', e?.message || e)
  process.exitCode = 1
} finally {
  clearTimeout(t)
  await stop({ profile }).catch(() => {})
  process.exit(process.exitCode || 0)
}
