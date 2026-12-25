import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { disarmAllAppHrefs, installAppShield } from './app-shield.js'
import { createHuman } from './humanize.js'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')

async function withPage(fn) {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  })
  const page = await browser.newPage()
  await page.setContent('<button id="tap">전화</button>')
  try {
    await fn(page)
  } finally {
    await browser.close()
  }
}

function hangClick(page, fireDomClick) {
  const wrap = (loc) => new Proxy(loc, {
    get(target, prop) {
      if (prop === 'first') return () => wrap(target.first())
      if (prop === 'click') {
        return async () => {
          if (fireDomClick) {
            await page.evaluate(() => {
              document.querySelector('#tap')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
            })
          }
          await new Promise(() => {})
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const orig = page.locator.bind(page)
  page.locator = (selector) => wrap(orig(selector))
}

test('click counts when the page got the click but Playwright never finishes', async () => {
  await withPage(async (page) => {
    hangClick(page, true)
    const human = await createHuman(page, () => 0.5)
    const t0 = Date.now()
    const ok = await human.click('#tap', { waitForSelector: 1000, noWaitAfter: true, timeoutMs: 2500 })
    assert.equal(ok, true)
    assert.ok(Date.now() - t0 < 2000)
  })
})

test('shielded tel click still counts when the page received it', async () => {
  await withPage(async (page) => {
    await page.setContent('<a id="tap" href="tel:01012345678">전화</a>')
    await installAppShield(page)
    await disarmAllAppHrefs(page)
    hangClick(page, true)
    const human = await createHuman(page, () => 0.5)
    const ok = await human.click('#tap', { waitForSelector: 1000, noWaitAfter: true, timeoutMs: 2500 })
    assert.equal(ok, true)
  })
})

test('scroll finishes when the wheel never returns', { timeout: 8000 }, async () => {
  await withPage(async (page) => {
    await page.setContent('<div style="height:4000px">본문</div>')
    page.mouse.wheel = () => new Promise(() => {})
    const human = await createHuman(page, () => 0.5)
    const t0 = Date.now()
    await human.scroll(1)
    assert.ok(Date.now() - t0 < 7000)
  })
})

test('click does not leave window flags', async () => {
  await withPage(async (page) => {
    const human = await createHuman(page, () => 0.5)
    await human.click('#tap', { waitForSelector: 1000, noWaitAfter: true, timeoutMs: 2500 })
    const flags = await page.evaluate(() => ({
      hit: window.__mmaClickHit,
      off: window.__mmaClickOff,
      shield: window.__mmaAppShield,
    }))
    assert.equal(flags.hit, undefined)
    assert.equal(flags.off, undefined)
    assert.equal(flags.shield, undefined)
  })
})

test('click stays failed when Playwright hangs and the page got nothing', async () => {
  await withPage(async (page) => {
    hangClick(page, false)
    const human = await createHuman(page, () => 0.5)
    const ok = await human.click('#tap', { waitForSelector: 800, noWaitAfter: true, timeoutMs: 1200 })
    assert.equal(ok, false)
  })
})
