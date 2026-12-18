// 기본 랜덤 키워드. 서버에서 받은 목록(MMA_KEYWORDS_FILE, JSON 배열)이 있으면 그것을 쓴다.
export const DEFAULT_KEYWORDS = [
  '문잠김',
  '도어락잠김',
  '도어락개문',
  '문이잠겼어요',
  '문 잠김',
  '문이 안 열려요',
  '문 안열려',
  '도어락 안열려',
  '도어락 고장',
  '도어락 먹통',
  '도어락 비밀번호 잊어버림',
  '도어락 비밀번호 모름',
  '도어락 비밀번호 초기화',
  '도어락 리셋',
  '도어락 리셋방법',
  '도어락 건전지 교체',
  '도어락 배터리 방전',
  '도어락 비상키',
  '도어락 열쇠구멍',
  '현관문 잠김',
  '현관 도어락',
  '현관문 안열림',
  '스마트도어락 잠김',
  '디지털도어락 고장',
  '도어락 강제개문',
  '도어락 비상개문',
  '문따기',
  '문 따기',
  '잠긴 문 열기',
  '잠긴 현관문',
  '열쇠 분실 문잠김',
  '열쇠 두고 나옴',
  '열쇠를 집에 두고 나왔어요',
  '도어락 카드키 분실',
  '도어락 비밀번호 변경',
  '도어락 임시비밀번호',
  '도어락 소음',
  '도어락 삐소리',
  '도어락 에러',
  '도어락 오류코드',
  '도어락 설치',
  '도어락 교체',
  '도어락 추천',
  '도어락 순위',
  '도어락 가격',
  '도어락 가격 비교',
  '보조키 잠김',
  '문고리 고장',
  '잠금장치 고장',
  '집이 잠겼어요',
]

import { readFileSync, statSync } from 'node:fs'

let cache = { path: '', mtime: -1, list: null }

// 호출할 때마다 파일이 바뀌었는지(mtime) 보고 다시 읽는다. 읽지 못하거나 비어 있으면 기본 목록.
export function randomKeywords() {
  const path = process.env.MMA_KEYWORDS_FILE
  if (!path) return DEFAULT_KEYWORDS
  try {
    const mtime = statSync(path).mtimeMs
    if (cache.path !== path || cache.mtime !== mtime) {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      const list = Array.isArray(parsed) ? parsed.filter((w) => typeof w === 'string' && w.trim()) : []
      cache = { path, mtime, list }
    }
    return cache.list.length ? cache.list : DEFAULT_KEYWORDS
  } catch {
    return DEFAULT_KEYWORDS
  }
}
