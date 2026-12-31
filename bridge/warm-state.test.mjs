import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as warm from './warm.js'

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

test('전화 href가 tel:이면 상세로 확인한다', async (t) => {
  const box = () => ({ width: 40, height: 20 })
  const heading = { innerText: '업체', getBoundingClientRect: box, closest: () => null }
  const tel = { innerText: '전화', getBoundingClientRect: box, closest: () => null }
  globalThis.document = {
    querySelectorAll: (selector) => {
      if (selector.includes('h1')) return [heading]
      if (selector.includes('href^="tel:"')) return [tel]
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

test('새 탭이 열리면 닫고 원래 탭에 남는다', { timeout: 20000 }, async () => {
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  const { chromium } = require('playwright-core')
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  })
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await page.setContent('<button id="go" onclick="window.open(\'about:blank\')">열기</button>')
  warm.watchExtraTabs(ctx, page, null)
  try {
    await page.click('#go')
    await page.waitForTimeout(600)
    assert.equal(ctx.pages().length, 1)
    assert.equal(ctx.pages()[0], page)
    assert.equal(page.isClosed(), false)
  } finally {
    await browser.close()
  }
})

test('방문 뒤에는 그대로 두거나 뒤로가기를 여러 번 누른다', { timeout: 20000 }, async () => {
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  const { chromium } = require('playwright-core')
  const http = await import('node:http')
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<p>${req.url}</p>`)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  })
  const page = await browser.newPage()
  try {
    for (const path of ['/list', '/home', '/photo', '/info']) {
      await page.goto(`http://127.0.0.1:${port}${path}`)
    }
    const human = { page, think: async () => {} }
    assert.equal(await warm.leavePlace(human, () => 0.1, undefined, [], null), 'stay')
    assert.equal(page.url().endsWith('/info'), true)
    const kind = await warm.leavePlace(human, () => 0.9, undefined, [], null)
    assert.equal(kind, 'back')
    assert.equal(page.url().includes('/info'), false)
  } finally {
    await browser.close()
    server.close()
  }
})

test('복구 실패와 탭 미확인은 홈 방문으로 대체하지 않는다', async () => {
  const page = pageStub({ $$eval: async () => [] })
  assert.deepEqual(await warm.mobileTabsAfterRecovery(page, '123', false), { ok: false, reason: 'recovery_failed' })
  assert.deepEqual(await warm.mobileTabsAfterRecovery(page, '123', true), { ok: false, reason: 'tabs_unverified' })
  page.$$eval = async () => ['home']
  page.evaluate = async () => false
  assert.equal((await warm.mobileTabsAfterRecovery(page, '123', true)).ok, false)
})

