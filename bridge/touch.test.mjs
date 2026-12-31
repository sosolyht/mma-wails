import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { touchPinch, touchSwipe, touchSwipeX, touchTap } from './touch.js'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')

function fakePage(sent, viewport = { width: 360, height: 740 }) {
  return {
    viewportSize: () => viewport,
    context: () => ({
      newCDPSession: async () => ({
        send: async (method, params) => {
          sent.push({ method, ...params })
        },
      }),
    }),
  }
}

function swipeYs(sent) {
  return sent.flatMap((e) => (e.touchPoints || []).map((p) => p.y))
}

test('touchTap은 start 다음 end를 보낸다', async () => {
  const sent = []
  assert.equal(await touchTap(fakePage(sent), 12, 34, undefined, 2000), true)
  assert.equal(sent[0].type, 'touchStart')
  assert.equal(sent[0].touchPoints[0].x, 12)
  assert.equal(sent.at(-1).type, 'touchEnd')
  assert.equal(sent.some((e) => e.method !== 'Input.dispatchTouchEvent'), false)
})

test('touchTap 움직임은 탭마다 횟수와 거리가 달라진다', async () => {
  const moveCounts = new Set()
  const distances = []
  for (let i = 0; i < 48; i++) {
    const sent = []
    assert.equal(await touchTap(fakePage(sent), 40, 80, undefined, 2000), true)
    assert.equal(sent[0].type, 'touchStart')
    assert.equal(sent.at(-1).type, 'touchEnd')
    const moves = sent.filter((e) => e.type === 'touchMove')
    moveCounts.add(moves.length)
    const start = sent[0].touchPoints[0]
    for (const move of moves) {
      const p = move.touchPoints[0]
      const dist = Math.hypot(p.x - start.x, p.y - start.y)
      assert.ok(dist > 0 && dist <= 3.5, `tap drift ${dist}`)
      distances.push(dist)
    }
  }
  assert.ok(moveCounts.has(0), '가끔은 거의 안 움직인다')
  assert.ok(moveCounts.has(1), '가끔은 한 번 움직인다')
  assert.ok(moveCounts.has(2), '가끔은 두 번 움직인다')
  assert.ok(distances.some((d) => d < 1), '1픽셀 미만 이동이 있다')
  assert.ok(distances.some((d) => d > 2), '2픽셀 넘는 이동이 있다')
})

test('touchSwipe는 컨테이너를 스크롤하지 않고 터치 이동만 한다', async () => {
  const sent = []
  assert.equal(await touchSwipe(fakePage(sent), 40, 300, 800, undefined, 2000), true)
  assert.equal(sent[0].type, 'touchStart')
  assert.ok(sent.some((e) => e.type === 'touchMove'))
  assert.equal(sent.at(-1).type, 'touchEnd')
})

test('가로 스와이프는 손가락을 좌우로 옮긴다', async () => {
  const sent = []
  assert.equal(await touchSwipeX(fakePage(sent), 280, 360, -180, undefined, 2000), true)
  const xs = sent.flatMap((e) => (e.touchPoints || []).map((p) => p.x))
  assert.ok(xs.at(-1) < xs[0] - 80, `x ${xs[0]} → ${xs.at(-1)}`)
})

test('핀치는 손가락 두 개를 벌리거나 모은다', async () => {
  const sent = []
  assert.equal(await touchPinch(fakePage(sent), 180, 360, true, undefined, 2000), true)
  assert.equal(sent[0].touchPoints.length, 2)
  assert.deepEqual(sent[0].touchPoints.map((p) => p.id).sort(), [0, 1])
  const start = Math.abs(sent[0].touchPoints[1].x - sent[0].touchPoints[0].x)
  const moved = sent.filter((e) => e.type === 'touchMove').at(-1)
  const end = Math.abs(moved.touchPoints[1].x - moved.touchPoints[0].x)
  assert.ok(end > start + 20, `span ${start} → ${end}`)
  assert.equal(sent.at(-1).type, 'touchEnd')
})

test('touchSwipe 좌표는 화면 안에 머문다', async () => {
  const sent = []
  const vp = { width: 360, height: 740 }
  assert.equal(await touchSwipe(fakePage(sent, vp), 180, 220, 1400, undefined, 2000), true)
  const ys = swipeYs(sent)
  assert.ok(ys.length >= 2)
  assert.equal(ys.every((y) => y >= 1 && y <= vp.height - 1), true)
})

test('지도 위 목록보기를 누르면 목록이 열린다', async () => {
  const { ensurePlaceListOpen } = await import('./warm.js')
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
  await page.setContent(`
    <style>
      html, body { margin: 0; height: 100%; overflow: hidden; }
      #map { position: fixed; inset: 50px 0 80px; background: #cde; z-index: 2; }
      #_list_scroll_container { height: 740px; overflow: auto; }
      .pad { height: 2400px; padding-top: 680px; }
      #open { position: fixed; left: 120px; top: 610px; width: 110px; height: 42px; z-index: 3; }
    </style>
    <div id="map"></div>
    <a id="open" href="#">목록보기</a>
    <div id="_list_scroll_container"><div class="pad">목록카드</div></div>
    <script>
      document.getElementById('open').addEventListener('click', (e) => {
        e.preventDefault()
        document.getElementById('map').remove()
        document.getElementById('open').remove()
      })
    </script>
  `)
  try {
    const covered = await page.evaluate(() => document.elementFromPoint(180, 360)?.id)
    assert.equal(covered, 'map')
    await ensurePlaceListOpen(page, undefined, true)
    const open = await page.evaluate(() => ({
      map: !!document.getElementById('map'),
      hit: document.elementFromPoint(180, 360)?.closest('#_list_scroll_container') != null,
    }))
    assert.equal(open.map, false)
    assert.equal(open.hit, true)
  } finally {
    await browser.close()
  }
})

test('모바일 목록 스와이프는 prevent_scroll 컨테이너를 내린다', async () => {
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
  await page.setContent(`
    <style>
      html, body { margin: 0; height: 100%; overflow: hidden; }
      #_list_scroll_container { height: 740px; overflow: auto; }
      .pad { height: 4000px; }
    </style>
    <div id="_list_scroll_container"><div class="pad">목록</div></div>
  `)
  try {
    const before = await page.evaluate(() => document.querySelector('#_list_scroll_container').scrollTop)
    assert.equal(await touchSwipe(page, 180, 220, 1400, undefined, 2500), true)
    const after = await page.evaluate(() => document.querySelector('#_list_scroll_container').scrollTop)
    assert.ok(after > before + 80, `scrollTop ${before} → ${after}`)
  } finally {
    await browser.close()
  }
})
