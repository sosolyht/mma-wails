import assert from 'node:assert/strict'
import { test } from 'node:test'
import { touchSwipe, touchTap } from './touch.js'

function fakePage(sent) {
  return {
    context: () => ({
      newCDPSession: async () => ({
        send: async (method, params) => {
          sent.push({ method, ...params })
        },
      }),
    }),
  }
}

test('touchTap은 start 다음 end를 보낸다', async () => {
  const sent = []
  assert.equal(await touchTap(fakePage(sent), 12, 34, undefined, 2000), true)
  assert.equal(sent[0].type, 'touchStart')
  assert.equal(sent[0].touchPoints[0].x, 12)
  assert.equal(sent.at(-1).type, 'touchEnd')
  assert.equal(sent.some((e) => e.method !== 'Input.dispatchTouchEvent'), false)
})

test('touchSwipe는 컨테이너를 스크롤하지 않고 터치 이동만 한다', async () => {
  const sent = []
  assert.equal(await touchSwipe(fakePage(sent), 40, 300, 800, undefined, 2000), true)
  assert.equal(sent[0].type, 'touchStart')
  assert.ok(sent.some((e) => e.type === 'touchMove'))
  assert.equal(sent.at(-1).type, 'touchEnd')
})
