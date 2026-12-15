// What 병무청 keeps of a profile on this computer, beside and inside the SDK's files.
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultCacheDir, getProfileDir, listProfileEntries, readProfileMeta } from 'anti-detect-browser'

export const entryOf = (name) => listProfileEntries(defaultCacheDir()).find((e) => e.name === name)

// The folder of a profile, with its identity record written down. A folder made
// by an old SDK has none yet; asking for it by name gives it one.
export function dirOf(name) {
  const entry = entryOf(name)
  if (!entry) throw new Error('프로필이 없습니다')
  return entry.origin === 'legacy' ? getProfileDir(name) : entry.dir
}

// A proxy is written as one string everywhere in 병무청: a proxy URL, or
// managed://<id> for one of Antibrow's own proxies.
const MANAGED = 'managed://'

export const managedId = (proxy) => (proxy?.startsWith(MANAGED) ? proxy.slice(MANAGED.length) : '')

// What launch() takes for that string.
export function proxyOptions(proxy) {
  const id = managedId(proxy)
  return id ? { proxyId: id } : proxy ? { proxy } : {}
}

// The proxy is kept in the SDK's own record of the profile, the same place the
// Antibrow desktop app keeps it.
export function bindingToProxy(binding) {
  if (binding?.kind === 'managed') return MANAGED + binding.managedProxyId
  return binding?.kind === 'url' ? binding.url : ''
}

export function proxyToBinding(proxy) {
  if (!proxy) return undefined
  const id = managedId(proxy)
  return id ? { kind: 'managed', managedProxyId: id } : { kind: 'url', url: proxy }
}

export const proxyOf = (entry) => (entry ? bindingToProxy(readProfileMeta(entry.dir)?.proxy) : '')

// 병무청's own settings for a profile, beside the SDK's files in its folder: the
// launch switches the SDK takes per launch, a note, and the last proxy check.
const SETTINGS_FILE = 'mma.json'
const OLD_SETTINGS_FILE = 'gnar.json' // written by earlier versions

export function readSettings(dir) {
  for (const file of [SETTINGS_FILE, OLD_SETTINGS_FILE]) {
    try {
      return JSON.parse(readFileSync(join(dir, file), 'utf8')) ?? {}
    } catch {
      // not there, or not readable: try the older name
    }
  }
  return {}
}

export function writeSettings(dir, settings) {
  writeFileSync(join(dir, SETTINGS_FILE), JSON.stringify(settings, null, 2))
}

// Chromium on Windows keeps <profile>/user-data/lockfile open while the profile
// is open. The SDK's own check looks for a Linux-only SingletonLock, so on Windows
// a second launch is not stopped: Chromium hands it to the browser already open,
// which opens one more window, and the new process exits.
export function openElsewhere(entry) {
  const lock = entry && join(entry.dir, 'user-data', 'lockfile')
  if (!lock || !existsSync(lock)) return false
  try {
    closeSync(openSync(lock, 'r+'))
    return false
  } catch (e) {
    return e.code === 'EBUSY' || e.code === 'EPERM'
  }
}
