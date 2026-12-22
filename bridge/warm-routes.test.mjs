import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installWarmRoutes } from './warm-routes.js'

// 라우트 핸들러만 꺼내 요청 하나를 흘려 보낸다
async function outcome(url, resourceType) {
  let handler
  await installWarmRoutes({ route: async (_, h) => { handler = h } }, { allowImages: false })
  let did
  await handler({
    request: () => ({ url: () => url, method: () => 'GET', resourceType: () => resourceType }),
    continue: async () => { did = 'continue' },
    abort: async () => { did = 'abort' },
    fulfill: async () => { did = 'fulfill' },
  })
  return did
}

test('네이버 검색 자동완성은 프록시로 그대로 나간다', async () => {
  for (const url of [
    'https://mac.search.naver.com/mobile/ac?q=a&_callback=x',
    'https://ac.search.naver.com/nx/ac?q=a',
  ]) {
    assert.equal(await outcome(url, 'script'), 'continue', url)
  }
})
