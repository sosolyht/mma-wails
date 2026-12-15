// The paid side of Antibrow: the account and managed proxies.
import { createHash } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_RELAY_HOST,
  DEFAULT_SERVER,
  activateProxy,
  claimManagedProxy,
  defaultCacheDir,
  getAccount,
  issueProxyTicket,
  listProfileEntries,
  listProxies,
  managedProxyToRelayUrl,
  readProfileMeta,
  releaseManagedProxy,
  resolveServer,
  revokeProxyTicket,
  swapManagedProxy,
  writeProfileMeta,
} from 'anti-detect-browser'
import { managedId, proxyOf } from './files.js'

const status = (e) => Number(/HTTP (\d{3})/.exec(String(e?.message))?.[1] ?? 0)

// The SDK's refusals are in English with the raw answer behind them.
async function asked(what, call) {
  try {
    return await call()
  } catch (e) {
    const code = status(e)
    if (code === 401) throw new Error(`${what}: API 키가 맞지 않습니다`)
    if (code === 403 || /quota/i.test(e.message)) throw new Error(`${what}: 지금 요금제에서 쓸 수 없거나 한도를 다 썼습니다`)
    if (code === 429) throw new Error(`${what}: 요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요`)
    throw new Error(`${what}: ${e.message}`)
  }
}

function needKey(key) {
  if (!key) throw new Error('Antibrow API 키를 먼저 넣어 주세요')
}

// ---- the account ----

// The SDK keeps the plan's license for up to a day in the temp folder. After an
// upgrade that copy still says one browser at a time and no cloud, so it is
// dropped when it disagrees with the account. The name is the SDK's own.
export function licenseFile(key) {
  const id = createHash('sha256').update(`${key}|${resolveServer()}`).digest('hex').slice(0, 16)
  return join(tmpdir(), 'anti-detect-browser', `license-${id}.json`)
}

function dropStaleLicense(key, plan) {
  const file = licenseFile(key)
  try {
    const cached = JSON.parse(readFileSync(file, 'utf8'))
    if (cached.mi !== plan.concurrency || !!cached.sync !== !!plan.syncEnabled) rmSync(file, { force: true })
  } catch {
    // nothing cached yet
  }
}

// The account's email stays in the SDK: the screen has no use for it.
export async function account({ key }) {
  needKey(key)
  const a = await asked('요금제 확인', () => getAccount({ key }))
  dropStaleLicense(key, a)
  return {
    plan: a.plan ?? '',
    expiresAt: a.expiresAt ?? '',
    concurrency: a.concurrency ?? 1,
  }
}

// ---- Antibrow's own proxies ----

const usersOf = (id) => listProfileEntries(defaultCacheDir()).filter((e) => managedId(proxyOf(e)) === id)

export async function managedProxies({ key }) {
  needKey(key)
  const { proxies, quota } = await asked('Antibrow 프록시', () => listProxies({ key }))
  return {
    proxies: (proxies ?? []).map((p) => ({
      id: p.id,
      protocol: p.protocol ?? '',
      status: p.status ?? '',
      usedBy: usersOf(p.id).map((e) => e.name),
    })),
    quota: {
      limit: quota?.limit ?? 0,
      used: quota?.usedThisMonth ?? 0,
      remaining: quota?.remaining ?? 0,
      held: quota?.holdCount ?? 0,
      holdCap: quota?.holdCap ?? 0,
    },
  }
}

export async function claimProxy({ key }) {
  needKey(key)
  const p = await asked('프록시 받기', () => claimManagedProxy({ key }))
  return { id: p.id }
}

// A new exit for the same slot. Profiles on the old one move to the new one.
export async function swapProxy({ key, id }, running) {
  needKey(key)
  const users = usersOf(id)
  const on = users.filter((e) => running(e.name))
  if (on.length) throw new Error(`이 프록시로 켜져 있는 프로필을 먼저 정지해 주세요: ${on.map((e) => e.name).join(', ')}`)
  const next = await asked('프록시 교체', () => swapManagedProxy({ key, proxyId: id }))
  for (const e of users) {
    writeProfileMeta(e.dir, { ...readProfileMeta(e.dir), proxy: { kind: 'managed', managedProxyId: next.id } })
  }
  return { id: next.id }
}

export async function releaseProxy({ key, id }) {
  needKey(key)
  const users = usersOf(id)
  if (users.length) throw new Error(`이 프록시를 쓰는 프로필이 있습니다: ${users.map((e) => e.name).join(', ')}. 먼저 다른 프록시로 바꿔 주세요`)
  await asked('프록시 반납', () => releaseManagedProxy({ key, proxyId: id }))
  return {}
}

// A managed proxy has no address of its own: each use gets a short-lived ticket.
// `use` is handed the URL that works until the ticket is taken back.
export async function withTicket({ key, id }, use) {
  needKey(key)
  const ticket = await asked('Antibrow 프록시', async () => {
    await activateProxy({ key, proxyId: id })
    return issueProxyTicket({ key, proxyId: id, label: 'check' })
  })
  try {
    const host = resolveServer() === DEFAULT_SERVER ? DEFAULT_RELAY_HOST : ticket.host
    return await use(managedProxyToRelayUrl(ticket.username, ticket.password, host))
  } finally {
    revokeProxyTicket({ key, proxyId: id, ticketId: ticket.ticketId }).catch(() => {})
  }
}
