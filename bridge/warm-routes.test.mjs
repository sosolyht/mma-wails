import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installWarmRoutes } from './warm-routes.js'

// 라우트 핸들러만 꺼내 요청 하나를 흘려 보낸다
async function outcome(url, resourceType, opts = {}) {
  let handler
  await installWarmRoutes({ route: async (_, h) => { handler = h } }, { allowImages: false, ...opts })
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

test('기본은 이미지를 막고 CSS는 통과한다', async () => {
  assert.equal(await outcome('https://example.com/a.png', 'image'), 'abort')
  assert.equal(await outcome('https://ssl.pstatic.net/static/a.css', 'stylesheet'), 'continue')
})

test('테더링이면 정적 파일도 브라우저 프록시로 나간다', async () => {
  assert.equal(await outcome('https://ssl.pstatic.net/static/a.js', 'script', { viaProxy: true }), 'continue')
})

test('테더링이면 캐시 시드를 받지 않는다', async () => {
  const src = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('./warm.js', import.meta.url), 'utf8'),
  )
  assert.match(src, /if \(!tether\) await ensureRemoteAssetCache/)
})

test('캐시 응답에 x-mma-cache 헤더가 없다', async () => {
  const src = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('./warm-routes.js', import.meta.url), 'utf8'),
  )
  assert.equal(/x-mma-cache/.test(src), false)
})
