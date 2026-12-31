import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { createHuman } from './humanize.js'
import { browseMobileTab } from './place-browse.js'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')

async function withPage(html, fn) {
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
  await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1">${html}`)
  try {
    await fn(page)
  } finally {
    await browser.close()
  }
}

test('정보 탭은 소개를 펼치고 천천히 읽는다', { timeout: 30000 }, async () => {
  await withPage(`
    <style>
      body { margin: 0; font: 16px sans-serif; }
      #copy { height: 120px; overflow: hidden; }
      #copy.open { height: auto; }
      .pad { height: 1600px; }
    </style>
    <h2>소개</h2>
    <div id="copy">짧은 소개입니다. 아래 문장은 펼친 뒤에만 보입니다. 도어락 설치와 교체를 안내합니다.</div>
    <a href="#" id="more" aria-expanded="false">펼쳐보기</a>
    <div class="pad">아래</div>
    <script>
      document.getElementById('more').addEventListener('click', (e) => {
        e.preventDefault()
        document.getElementById('copy').classList.add('open')
        document.getElementById('more').setAttribute('aria-expanded', 'true')
      })
    </script>
  `, async (page) => {
    const human = await createHuman(page, () => 0.4, undefined, { mobile: true })
    const before = await page.evaluate(() => window.scrollY)
    await browseMobileTab(human, () => 0.4, 'information', 6, 7, undefined)
    const state = await page.evaluate(() => ({
      open: document.getElementById('copy').classList.contains('open'),
      y: window.scrollY,
    }))
    assert.equal(state.open, true)
    assert.ok(state.y > before, `scroll ${before} → ${state.y}`)
  })
})

test('사진 탭은 보이는 사진을 열고 옆으로 넘긴다', { timeout: 25000 }, async () => {
  await withPage(`
    <style>
      body { margin: 0; }
      a.place_thumb { display: block; width: 160px; height: 160px; margin: 140px 16px; background: #ccc; }
      #viewer { display: none; position: fixed; inset: 0; background: #111; color: #fff; }
      #viewer.on { display: block; }
      #back { position: absolute; left: 8px; top: 8px; width: 40px; height: 40px; }
    </style>
    <a class="place_thumb" href="#">사진</a>
    <div id="viewer">
      <button id="back" aria-label="나가기">나가기</button>
      <p id="n">현재 이미지 1 전체 이미지 / 3</p>
    </div>
    <script>
      let n = 1
      const viewer = document.getElementById('viewer')
      document.querySelector('a.place_thumb').addEventListener('click', (e) => {
        e.preventDefault()
        viewer.classList.add('on')
      })
      document.getElementById('back').addEventListener('click', () => viewer.classList.remove('on'))
      let x0 = 0
      viewer.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX })
      viewer.addEventListener('touchend', (e) => {
        const dx = e.changedTouches[0].clientX - x0
        if (Math.abs(dx) < 60) return
        n = dx < 0 ? Math.min(3, n + 1) : Math.max(1, n - 1)
        document.getElementById('n').textContent = '현재 이미지 ' + n + ' 전체 이미지 / 3'
        window.__photo = n
      })
    </script>
  `, async (page) => {
    const human = await createHuman(page, () => 0.2, undefined, { mobile: true })
    await browseMobileTab(human, () => 0.2, 'photo', 3, 4, undefined)
    const state = await page.evaluate(() => ({
      open: document.getElementById('viewer').classList.contains('on'),
      n: window.__photo || 1,
    }))
    assert.equal(state.open, false)
    assert.ok(state.n >= 2, `photo ${state.n}`)
  })
})

test('지도는 한 손가락으로 밀거나 두 손가락으로 확대한다', { timeout: 20000 }, async () => {
  await withPage(`
    <style>
      body { margin: 0; }
      canvas { display: block; width: 360px; height: 520px; margin-top: 110px; background: #dfe; }
    </style>
    <canvas class="mapboxgl-canvas" width="360" height="520"></canvas>
    <script>
      const c = document.querySelector('canvas')
      window.__map = { pan: 0, pinch: 0 }
      let pts = []
      c.addEventListener('touchstart', (e) => { pts = [...e.touches].map((t) => ({ x: t.clientX, y: t.clientY })) })
      c.addEventListener('touchend', (e) => {
        if (pts.length >= 2 || e.changedTouches.length >= 2) window.__map.pinch += 1
        else if (pts.length === 1) window.__map.pan += 1
      })
    </script>
  `, async (page) => {
    const human = await createHuman(page, () => 0.3, undefined, { mobile: true })
    await browseMobileTab(human, () => 0.3, 'location', 3, 3, undefined)
    const map = await page.evaluate(() => window.__map)
    assert.ok(map.pan + map.pinch >= 1, JSON.stringify(map))
  })
})
