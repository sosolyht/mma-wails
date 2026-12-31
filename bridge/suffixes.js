// 그룹 검색어 뒤에 붙이는 말. 서버에서 받은 목록(MMA_SUFFIXES_FILE)이 있으면 그것을 쓴다.
export const DEFAULT_SUFFIXES = [
  '수리',
  '출장',
  '24시간',
  '24시간출장',
  '긴급출장',
  '고장',
  '교체',
  '설치',
  '열쇠',
  '개문',
  '긴급',
  '24시',
  '근처',
  '업체',
  '출장수리',
  '문열기',
  '비밀번호',
  '번호키',
  '당일출장',
  '야간출장',
]

import { readFileSync, statSync } from 'node:fs'

let cache = { path: '', mtime: -1, list: null }

export function keywordSuffixes() {
  const path = process.env.MMA_SUFFIXES_FILE
  if (!path) return DEFAULT_SUFFIXES
  try {
    const mtime = statSync(path).mtimeMs
    if (cache.path !== path || cache.mtime !== mtime) {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      const list = Array.isArray(parsed) ? parsed.filter((w) => typeof w === 'string' && w.trim()).map((w) => w.trim()) : []
      cache = { path, mtime, list }
    }
    return cache.list
  } catch {
    return DEFAULT_SUFFIXES
  }
}

/** 원래 검색어와, 접미어를 띄우거나 붙인 검색어를 섞어 고른다. */
export function huntQuery(keyword, suffixes, rng = Math.random) {
  const key = String(keyword || '').trim()
  const list = (suffixes || []).map((s) => String(s || '').trim()).filter(Boolean)
  if (!key || !list.length || rng() < 0.5) return key
  const suffix = list[Math.min(list.length - 1, Math.floor(rng() * list.length))]
  if (!suffix || key.endsWith(suffix)) return key
  return rng() < 0.5 ? `${key} ${suffix}` : `${key}${suffix}`
}
