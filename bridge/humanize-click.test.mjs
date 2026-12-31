import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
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

async function withMobilePage(html, fn) {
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
  await page.setContent(html)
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

test('모바일 스크롤 거리는 짧은 것과 긴 것이 섞인다', { timeout: 40000 }, async () => {
  await withMobilePage('<meta name="viewport" content="width=device-width, initial-scale=1"><div style="height:8000px">본문</div>', async (page) => {
    const human = await createHuman(page, Math.random, undefined, {
      mobile: true,
      persona: {
        scrollStyle: 'mixed',
        scrollGain: 1,
        scrollUp: 0,
        paceMul: 1,
        thumbX: 0.5,
        thinkMin: 8,
        thinkMax: 12,
      },
    })
    const moves = []
    for (let i = 0; i < 16; i++) {
      await page.evaluate(() => window.scrollTo(0, 3000))
      const before = await page.evaluate(() => window.scrollY)
      await human.scroll(1)
      const after = await page.evaluate(() => window.scrollY)
      moves.push(after - before)
    }
    assert.ok(Math.min(...moves) < 160, `min ${Math.min(...moves)}`)
    assert.ok(Math.max(...moves) > 420, `max ${Math.max(...moves)}`)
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
      saw: document.querySelector('#tap')?.__mmaSawClick,
    }))
    assert.equal(flags.hit, undefined)
    assert.equal(flags.off, undefined)
    assert.equal(flags.shield, undefined)
    assert.equal(flags.saw, undefined)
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

test('mobile click hits a still expand button', async () => {
  await withMobilePage(`
    <button id="tap" style="position:absolute;left:40px;top:200px;width:280px;height:40px">펼쳐서 더보기</button>
    <script>
      window.n = 0
      document.getElementById('tap').addEventListener('click', () => { window.n++ })
    </script>
  `, async (page) => {
    const human = await createHuman(page, () => 0.5, undefined, { mobile: true })
    const ok = await human.click('#tap', { waitForSelector: 1000, noWaitAfter: true, timeoutMs: 2500 })
    const n = await page.evaluate(() => window.n)
    assert.equal(ok, true)
    assert.equal(n, 1)
  })
})

test('mobile click does not tap again after the page moves on', async () => {
  await withMobilePage(`
    <button id="tap" style="position:absolute;left:40px;top:200px;width:280px;height:40px">더보기</button>
    <script>
      window.n = 0
      window.addEventListener('click', (e) => {
        e.stopImmediatePropagation()
        window.n++
        setTimeout(() => history.pushState({}, '', '#next'), 750)
      }, true)
    </script>
  `, async (page) => {
    const human = await createHuman(page, () => 0.5, undefined, { mobile: true })
    const ok = await human.click('#tap', { waitForSelector: 1000, noWaitAfter: true, timeoutMs: 4000 })
    await page.waitForTimeout(1500)
    assert.equal(ok, true)
    assert.equal(await page.evaluate(() => window.n), 1)
  })
})

test('mobile click fails when the target never received the tap', async () => {
  await withMobilePage(`
    <button id="tap" style="position:absolute;left:40px;top:200px;width:280px;height:40px">펼쳐서 더보기</button>
    <div id="cover" style="position:fixed;inset:0;z-index:9"></div>
    <script>
      window.n = 0
      document.getElementById('tap').addEventListener('click', () => { window.n++ })
    </script>
  `, async (page) => {
    const human = await createHuman(page, () => 0.5, undefined, { mobile: true })
    const ok = await human.click('#tap', { waitForSelector: 1000, noWaitAfter: true, timeoutMs: 2500 })
    const n = await page.evaluate(() => window.n)
    assert.equal(n, 0)
    assert.equal(ok, false)
  })
})

test('mobile human leaves no mousePos on the next page', async () => {
  await withMobilePage('<p>첫 화면</p>', async (page) => {
    await createHuman(page, () => 0.5, undefined, { mobile: true })
    await page.goto('data:text/html,<p>다음 화면</p>')
    const flags = await page.evaluate(() => ({
      mousePos: window.mousePos,
      mouseTarget: window.mouseTarget,
      hasPos: Object.prototype.hasOwnProperty.call(window, 'mousePos'),
      hasTarget: Object.prototype.hasOwnProperty.call(window, 'mouseTarget'),
    }))
    assert.equal(flags.hasPos, false)
    assert.equal(flags.hasTarget, false)
    assert.equal(flags.mousePos, undefined)
    assert.equal(flags.mouseTarget, undefined)
  })
})

test('mobile click fallback stays touch, not mouse', async () => {
  await withMobilePage(`
    <button id="tap" style="position:absolute;left:40px;top:200px;width:280px;height:40px">펼쳐서 더보기</button>
    <script>
      window.pointers = []
      document.addEventListener('pointerdown', (e) => { window.pointers.push(e.pointerType) }, true)
    </script>
  `, async (page) => {
    const human = await createHuman(page, () => 0.5, undefined, { mobile: true })
    page.context().newCDPSession = async () => { throw new Error('no touch') }
    const ok = await human.click('#tap', { waitForSelector: 1000, noWaitAfter: true, timeoutMs: 12000 })
    const pointers = await page.evaluate(() => window.pointers)
    assert.equal(pointers.includes('mouse'), false)
    assert.equal(ok, false)
  })
})

test('mobile click waits until a moving expand button stops', async () => {
  await withMobilePage(`
    <button id="tap" style="position:absolute;left:40px;top:20px;width:280px;height:40px">펼쳐서 더보기</button>
    <script>
      window.n = 0
      document.getElementById('tap').addEventListener('click', () => { window.n++ })
    </script>
  `, async (page) => {
    const human = await createHuman(page, () => 0.5, undefined, { mobile: true })
    await page.evaluate(() => {
      const el = document.getElementById('tap')
      const started = Date.now()
      const id = setInterval(() => {
        const shiftY = 20 + ((Date.now() - started) % 180)
        el.style.top = shiftY + 'px'
        if (Date.now() - started > 900) {
          el.style.top = '212px'
          clearInterval(id)
        }
      }, 16)
    })
    const ok = await human.click('#tap', { waitForSelector: 2000, noWaitAfter: true, timeoutMs: 4000 })
    const n = await page.evaluate(() => window.n)
    assert.equal(ok, true)
    assert.equal(n, 1)
  })
})
