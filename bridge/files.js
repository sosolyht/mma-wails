// 병무청이 프로필마다 이 PC에 따로 적어 두는 것. 브라우저 데이터와 지문은 Antidetect 앱이 갖고 있고,
// 여기에는 앱의 API 가 담지 않는 것(메모·마지막 프록시 확인·워밍 기록)과 프록시 주소(비밀번호 포함)만 둔다.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const FILE = join(process.env.MMA_DATA_DIR || join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'mma'), 'profile-settings.json')

function readAll() {
  try {
    return JSON.parse(readFileSync(FILE, 'utf8')) ?? {}
  } catch {
    return {}
  }
}

function writeAll(all) {
  mkdirSync(dirname(FILE), { recursive: true })
  const tmp = FILE + '.tmp'
  writeFileSync(tmp, JSON.stringify(all, null, 2))
  renameSync(tmp, FILE)
}

export const readSettings = (name) => ({ ...(readAll()[name] ?? {}) })

export function writeSettings(name, settings) {
  const all = readAll()
  all[name] = settings
  writeAll(all)
}

export function renameSettings(from, to) {
  const all = readAll()
  if (all[from] === undefined) return
  all[to] = all[from]
  delete all[from]
  writeAll(all)
}

export function dropSettings(name) {
  const all = readAll()
  if (all[name] === undefined) return
  delete all[name]
  writeAll(all)
}

/** 다음 시작에 쓸 프록시 URL ("" 이면 없음) */
export const proxyOf = (name) => readSettings(name).proxy ?? ''
