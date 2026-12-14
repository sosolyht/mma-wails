import { createInterface } from 'node:readline'
import { listProfiles, openProfile } from 'anti-detect-browser'

/** @type {Map<string, {session: any, startTime: number, ip: string, country: string}>} */
const sessions = new Map()

async function list() {
  const names = new Set(listProfiles())
  for (const name of sessions.keys()) names.add(name)
  const profiles = [...names].sort().map((name) => {
    const s = sessions.get(name)
    return {
      name,
      running: !!s,
      startTime: s?.startTime ?? 0,
      ip: s?.ip ?? '',
      country: s?.country ?? '',
      preview: !!s,
    }
  })
  return { profiles }
}

async function start(params) {
  const name = params.profile
  if (!name) throw new Error('profile required')
  if (sessions.has(name)) return {}
  if (!params.key) throw new Error('API 키가 필요합니다')

  const session = await openProfile({
    key: params.key,
    profileName: name,
    headless: !!params.headless,
    label: name,
  })
  sessions.set(name, {
    session,
    startTime: Math.floor(Date.now() / 1000),
    ip: session.geo?.ip ?? '',
    country: session.geo?.country ?? '',
  })
  session.onExit?.(() => sessions.delete(name))
  return {}
}

async function stop(params) {
  const name = params.profile
  const s = sessions.get(name)
  if (!s) return {}
  sessions.delete(name)
  await s.session.close()
  return {}
}

async function screenshot(params) {
  const s = sessions.get(params.profile)
  if (!s) throw new Error('not running')
  const page = s.session.context.pages()[0] ?? (await s.session.context.newPage())
  const buf = await page.screenshot({ type: 'jpeg', quality: 60 })
  return { dataUrl: 'data:image/jpeg;base64,' + buf.toString('base64') }
}

async function handle(msg) {
  switch (msg.method) {
    case 'ping':
      return { ok: true }
    case 'list':
      return list()
    case 'start':
      return start(msg.params || {})
    case 'stop':
      return stop(msg.params || {})
    case 'screenshot':
      return screenshot(msg.params || {})
    default:
      throw new Error('unknown method: ' + msg.method)
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch (e) {
    process.stdout.write(JSON.stringify({ id: 0, ok: false, error: String(e) }) + '\n')
    return
  }
  try {
    const result = await handle(msg)
    process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result }) + '\n')
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))
    const code = err.name === 'ConcurrencyLimitError' || /concurrency/i.test(err.message)
      ? 'concurrency'
      : ''
    process.stdout.write(
      JSON.stringify({ id: msg.id, ok: false, error: err.message, code }) + '\n',
    )
  }
})
