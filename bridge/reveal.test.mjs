import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { createHuman } from './humanize.js'
import { revealHandle } from './reveal.js'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')

async function withList(fn) {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  })
  const ctx = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 360, height: 740 },
  })
  const page = await ctx.newPage()
  const cards = Array.from({ length: 40 }, (_, i) => `<div class="card"><a id="p${i}" href="#place-${i}">업체 ${i}</a></div>`).join('')
  await page.setContent(`
    <style>
      html, body { margin: 0; height: 100%; overflow: hidden; }
      #_list_scroll_container { height: 740px; overflow: auto; }
      .card { height: 160px; }
      a { display: block; padding: 18px; }
    </style>
    <div id="_list_scroll_container">${cards}</div>
  `)
  try {
    await fn(page)
  } finally {
    await browser.close()
  }
}

test('reveal brings a list card that starts far below the screen', { timeout: 30000 }, async () => {
  await withList(async (page) => {
    const handle = await page.locator('#p28').elementHandle()
    const before = await handle.boundingBox()
    assert.ok(before.y > 740, `starts off screen: ${before.y}`)
    await revealHandle(page, handle, true)
    const after = await handle.boundingBox()
    assert.ok(after.y >= 72 && after.y < 700, `still off screen: ${after.y}`)
  })
})

test('mobile click opens a list card that starts off screen', { timeout: 40000 }, async () => {
  await withList(async (page) => {
    const handle = await page.locator('#p28').elementHandle()
    const human = await createHuman(page, () => 0.5, undefined, { mobile: true })
    const ok = await human.click(handle, { waitForSelector: 8000, timeoutMs: 30000 })
    assert.equal(ok, true)
    assert.match(page.url(), /#place-28/)
  })
})
