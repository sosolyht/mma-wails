import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as warm from './warm.js'
import { installWarmRoutes } from './warm-routes.js'
import { installNetErrorLog } from './net-diag.js'

function pageStub(overrides = {}) {
  return {
    url: () => 'https://m.place.naver.com/place/123/home',
    waitForURL: async () => {},
    waitForLoadState: async () => {},
    locator: () => ({ innerText: async () => '' }),
    evaluate: async () => true,
    ...overrides,
  }
}

for (const stage of ['waitForURL', 'waitForLoadState']) {
  test(`${stage} 타임아웃은 URL이 일치해도 실패`, async () => {
    const page = pageStub({
      [stage]: async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }) },
    })
    assert.deepEqual(await warm.verifyPlaceEntry(page, '123'), { ok: false, reason: 'timeout' })
  })
}

test('상세 내용이 없거나 다른 경로에 ID만 있으면 미확인', async () => {
  const empty = pageStub({ evaluate: async () => false })
  assert.equal((await warm.verifyPlaceEntry(empty, '123')).reason, 'detail_unverified')
  const wrong = pageStub({ url: () => 'https://example.org/?next=/place/123/home' })
  assert.equal((await warm.verifyPlaceEntry(wrong, '123')).ok, false)
  assert.equal((await warm.verifyPlaceEntry(pageStub(), '123')).ok, true)
})

test('모바일 상세는 헤더 업체명과 전화번호가 보이면 확인한다', async (t) => {
  const box = () => ({ width: 40, height: 20 })
  const heading = { innerText: '업체', getBoundingClientRect: box, closest: () => null }
  const tel = { innerText: '전화', getBoundingClientRect: box, closest: () => null }
  const main = { closest: () => null, querySelectorAll: () => [] }
  globalThis.document = {
    querySelectorAll: (selector) => {
      if (selector.includes('main')) return [main]
      if (selector.includes('tel:')) return [tel]
      if (selector.includes('h1')) return [heading]
      return []
    },
  }
  globalThis.getComputedStyle = () => ({ visibility: 'visible' })
  t.after(() => {
    delete globalThis.document
    delete globalThis.getComputedStyle
  })
  const page = pageStub({ evaluate: async (fn) => fn() })
  assert.equal((await warm.verifyPlaceEntry(page, '123')).ok, true)
})

test('방어막이 전화 주소를 바꿔도 원래 번호 링크가 보이면 상세로 확인한다', async (t) => {
  const box = () => ({ width: 40, height: 20 })
  const heading = { innerText: '업체', getBoundingClientRect: box, closest: () => null }
  const tel = { innerText: '전화', getBoundingClientRect: box, closest: () => null }
  globalThis.document = {
    querySelectorAll: (selector) => {
      if (selector.includes('h1')) return [heading]
      if (selector.includes('data-mma-orig-href^="tel:"')) return [tel]
      return []
    },
  }
  globalThis.getComputedStyle = () => ({ visibility: 'visible' })
  t.after(() => {
    delete globalThis.document
    delete globalThis.getComputedStyle
  })
  const page = pageStub({ evaluate: async (fn) => fn() })
  assert.equal((await warm.verifyPlaceEntry(page, '123')).ok, true)
})

test('가려진 업체 정보와 빈 제목은 렌더 확인에서 제외한다', async (t) => {
  const heading = { innerText: '테스트', getBoundingClientRect: () => ({ width: 40, height: 20 }), closest: () => null }
  const address = { ...heading, innerText: '주소', visibility: 'hidden' }
  globalThis.document = {
    querySelectorAll: (selector) => selector.includes('address') ? [address] : [heading],
  }
  globalThis.getComputedStyle = (el) => ({ visibility: el.visibility ?? 'visible' })
  t.after(() => {
    delete globalThis.document
    delete globalThis.getComputedStyle
  })
  const page = pageStub({ evaluate: async (fn) => fn() })
  assert.equal((await warm.verifyPlaceEntry(page, '123')).ok, false)
  address.visibility = 'visible'
  assert.equal((await warm.verifyPlaceEntry(page, '123')).ok, true)
  heading.innerText = ' '
  assert.equal((await warm.verifyPlaceEntry(page, '123')).ok, false)
})

test('복구 실패와 탭 미확인은 홈 방문으로 대체하지 않는다', async () => {
  const page = pageStub({ $$eval: async () => [] })
  assert.deepEqual(await warm.mobileTabsAfterRecovery(page, '123', false), { ok: false, reason: 'recovery_failed' })
  assert.deepEqual(await warm.mobileTabsAfterRecovery(page, '123', true), { ok: false, reason: 'tabs_unverified' })
  page.$$eval = async () => ['home']
  page.evaluate = async () => false
  assert.equal((await warm.mobileTabsAfterRecovery(page, '123', true)).ok, false)
})

test('선택적 리소스 정책과 디버그 출력은 문서 상태와 분리된다', async () => {
  const debug = []
  let handle
  const page = { route: async (_, fn) => { handle = fn } }
  const routes = await installWarmRoutes(page, {
    allowImages: false,
    blockedTypes: ['font', 'document', 'fetch'],
    debug: (event) => debug.push(event),
  })
  assert.equal(routes.blocksType('document'), false)
  assert.equal(routes.blocksType('fetch'), false)
  assert.equal(routes.blocksType('stylesheet'), false)
  assert.equal(routes.blocksType('font'), true)
  let aborted = false
  const req = {
    url: () => 'https://example.org/test.woff?secret=private',
    resourceType: () => 'font',
    failure: () => ({ errorText: 'net::ERR_FAILED' }),
  }
  const notes = []
  const listeners = {}
  installNetErrorLog({ on: (name, fn) => { listeners[name] = fn } }, (msg) => notes.push(msg), routes)
  await handle({
    request: () => req,
    abort: async () => { aborted = true; listeners.requestfailed(req) },
  })
  assert.equal(aborted, true)
  assert.deepEqual(notes, [])
  listeners.requestfailed({ ...req })
  assert.equal(notes.length, 1)
  assert.equal(debug.length, 1)
  assert.equal(debug[0].reason, 'resource_policy')
  assert.equal(JSON.stringify(debug).includes('private'), false)
})
