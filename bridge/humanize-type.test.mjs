import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { createHuman } from './humanize.js'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')

const quiet = {
  typoRate: 0,
  pauseRate: 0,
  rereadRate: 0,
  typeBurst: false,
  typeDelayMin: 8,
  typeDelayMax: 12,
  wordPauseMin: 8,
  wordPauseMax: 12,
  thinkMin: 8,
  thinkMax: 12,
  paceMul: 1,
  clickHesitate: [8, 12],
  arriveBursts: [0, 0],
  searchBursts: [0, 0],
  scrollStyle: 'steady',
  scrollGain: 1,
  scrollUp: 0,
  tapBias: 0.5,
  thumbX: 0.5,
  overshootSpread: 4,
  overshootRadius: 70,
}

async function withInput(fn) {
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
    <input id="query" style="font-size:20px;width:90%;margin:24px;height:40px">
    <script>
      window.__keys = []
      const q = document.getElementById('query')
      for (const t of ['keydown', 'compositionstart', 'compositionupdate', 'compositionend', 'input']) {
        q.addEventListener(t, (e) => {
          window.__keys.push({
            t, key: e.key, keyCode: e.keyCode, data: e.data,
            inputType: e.inputType, value: q.value, trusted: e.isTrusted,
          })
        })
      }
    </script>
  `)
  try {
    await fn(page)
  } finally {
    await browser.close()
  }
}

test('한글 검색어는 조합 과정과 Process 키로 들어간다', async () => {
  await withInput(async (page) => {
    const human = await createHuman(page, () => 0.5, undefined, { mobile: true, persona: quiet })
    await human.type('#query', '일산')
    const got = await page.evaluate(() => ({
      value: document.getElementById('query').value,
      keys: window.__keys,
    }))
    assert.equal(got.value, '일산')
    assert.ok(got.keys.some((e) => e.t === 'compositionstart' && e.trusted))
    assert.ok(got.keys.some((e) => e.t === 'compositionupdate' && e.data === 'ㅇ'))
    assert.ok(got.keys.some((e) => e.t === 'compositionupdate' && e.data === '이'))
    assert.ok(got.keys.some((e) => e.t === 'compositionupdate' && e.data === '일'))
    assert.ok(got.keys.some((e) => e.t === 'keydown' && e.keyCode === 229))
    assert.equal(got.keys.some((e) => e.t === 'input' && e.inputType === 'insertText' && /[가-힣]/.test(e.data || '')), false)
  })
})

test('복합 모음·받침도 조합 단계로 들어간다', async () => {
  await withInput(async (page) => {
    const human = await createHuman(page, () => 0.5, undefined, { mobile: true, persona: quiet })
    await human.type('#query', '닭왜')
    const got = await page.evaluate(() => ({
      value: document.getElementById('query').value,
      updates: window.__keys.filter((e) => e.t === 'compositionupdate').map((e) => e.data),
    }))
    assert.equal(got.value, '닭왜')
    assert.ok(got.updates.includes('다'))
    assert.ok(got.updates.includes('달'))
    assert.ok(got.updates.includes('닭'))
    assert.ok(got.updates.includes('오'))
    assert.ok(got.updates.includes('왜'))
  })
})
