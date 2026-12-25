import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchAssetDirect, passthroughHeaders } from './asset-cache.js'

test('직행 fetch는 요청 UA를 그대로 쓰고 고정 기기를 넣지 않는다', async () => {
  const seen = {}
  const orig = globalThis.fetch
  globalThis.fetch = async (_url, opts) => {
    Object.assign(seen, opts.headers)
    return {
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3]),
      headers: { get: () => 'text/css' },
    }
  }
  try {
    const got = await fetchAssetDirect(
      'https://ssl.pstatic.net/static/a.css',
      1000,
      {
        'user-agent': 'Mozilla/5.0 TestUA',
        'accept-language': 'ko-KR',
        'sec-ch-ua': '"Chromium";v="120"',
      },
    )
    assert.ok(got?.body?.length)
    assert.equal(seen['user-agent'], 'Mozilla/5.0 TestUA')
    assert.equal(seen['accept-language'], 'ko-KR')
    assert.equal(seen['sec-ch-ua'], '"Chromium";v="120"')
    assert.equal(JSON.stringify(seen).includes('SM-S918B'), false)
  } finally {
    globalThis.fetch = orig
  }
})

test('passthroughHeaders는 브라우저 힌트만 고른다', () => {
  const h = passthroughHeaders({
    'User-Agent': 'UA1',
    accept: 'text/css',
    cookie: 'secret=1',
    'accept-language': 'ko',
  })
  assert.equal(h['user-agent'], 'UA1')
  assert.equal(h.accept, 'text/css')
  assert.equal(h['accept-language'], 'ko')
  assert.equal(h.cookie, undefined)
})
