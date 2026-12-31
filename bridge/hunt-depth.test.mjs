import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HUNT_ORGANIC_LIMIT, huntShouldContinue } from './warm.js'

test('광고를 뺀 업체가 100곳 안 되고 목록이 내려가면 계속 찾는다', () => {
  assert.equal(HUNT_ORGANIC_LIMIT, 100)
  assert.equal(huntShouldContinue({
    organic: 50, scrollMoved: true, grew: false, stagnant: 3, round: 4,
  }), true)
})

test('광고를 뺀 업체가 100곳이면 그만 찾는다', () => {
  assert.equal(huntShouldContinue({
    organic: 100, scrollMoved: true, grew: true, stagnant: 0, round: 8,
  }), false)
})

test('목록이 더 안 내려가고 새 업체도 없으면 그만 찾는다', () => {
  assert.equal(huntShouldContinue({
    organic: 50, scrollMoved: false, grew: false, stagnant: 4, round: 6,
  }), false)
})

test('목록 끝에서 새 업체가 없으면 스크롤이 조금 움직여도 그만 찾는다', () => {
  assert.equal(huntShouldContinue({
    organic: 53, scrollMoved: true, grew: false, stagnant: 0, round: 3, atEnd: true,
  }), false)
})
