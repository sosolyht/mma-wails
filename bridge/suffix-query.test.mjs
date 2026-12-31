import assert from 'node:assert/strict'
import { test } from 'node:test'
import { huntQuery } from './suffixes.js'

test('접미어가 없으면 원래 검색어만 쓴다', () => {
  assert.equal(huntQuery('일산도어락', [], () => 0.1), '일산도어락')
})

test('접미어가 있으면 원래 검색어와 붙인 검색어를 같이 쓴다', () => {
  const seen = new Set()
  for (let n = 0; n < 80; n++) seen.add(huntQuery('일산도어락', ['수리', '24시간출장'], Math.random))
  assert.ok(seen.has('일산도어락'), '원래 검색어')
  assert.ok([...seen].some((q) => q === '일산도어락 수리' || q === '일산도어락수리'), '수리')
  assert.ok([...seen].some((q) => q === '일산도어락 24시간출장' || q === '일산도어락24시간출장'), '24시간출장')
  for (const q of seen) {
    assert.ok(
      q === '일산도어락' || q === '일산도어락 수리' || q === '일산도어락수리'
        || q === '일산도어락 24시간출장' || q === '일산도어락24시간출장',
      q,
    )
  }
})
