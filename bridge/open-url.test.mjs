import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { isNetFail } from './net-diag.js'
import { openUrl } from './open-url.js'

const { chromium } = createRequire(import.meta.url)('playwright-core')

test('openUrl은 페이지를 열고 연결 오류를 알린다', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/go') {
      res.writeHead(302, { location: '/home' })
      res.end()
      return
    }
    res.end(`<title>${req.url}</title><p>ok</p>`)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  })
  try {
    const page = await browser.newPage()
    await openUrl(page, `${base}/go`, 10000)
    assert.equal(page.url(), `${base}/home`)
    await openUrl(page, `${base}/home`, 10000)
    assert.equal(await page.title(), '/home')
    await assert.rejects(openUrl(page, 'http://127.0.0.1:1/', 10000), (e) => isNetFail(e))
  } finally {
    await browser.close()
    server.close()
  }
})
