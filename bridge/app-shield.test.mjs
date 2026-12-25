import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { disarmAllAppHrefs, installAppShield, placeTapHandle } from './app-shield.js'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')

async function withPage(html, fn) {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  })
  const page = await browser.newPage()
  await page.setContent(html)
  try {
    await fn(page)
  } finally {
    await browser.close()
  }
}

test('전화 링크 href는 그대로 두고 클릭만 막는다', async () => {
  await withPage('<a id="call" href="tel:01012345678">전화</a>', async (page) => {
    await installAppShield(page)
    await disarmAllAppHrefs(page)
    const href = await page.getAttribute('#call', 'href')
    assert.equal(href, 'tel:01012345678')
    const marks = await page.evaluate(() => ({
      orig: document.querySelector('[data-mma-orig-href]'),
      shield: window.__mmaAppShield,
      tap: document.querySelector('[data-mma-tap]'),
    }))
    assert.equal(marks.orig, null)
    assert.equal(marks.shield, undefined)
    assert.equal(marks.tap, null)
    const nlog = await page.evaluate(() => {
      let fired = false
      document.querySelector('#call').addEventListener('click', () => { fired = true })
      document.querySelector('#call').click()
      return fired
    })
    assert.equal(nlog, true)
  })
})

test('placeTapHandle은 DOM에 속성을 붙이지 않는다', async () => {
  await withPage('<a id="call" href="tel:010" data-nlog-area="place.call">전화</a>', async (page) => {
    const handle = await placeTapHandle(page, 'call')
    assert.ok(handle)
    const marked = await page.evaluate(() => document.querySelector('[data-mma-tap]'))
    assert.equal(marked, null)
    await handle.dispose()
  })
})
