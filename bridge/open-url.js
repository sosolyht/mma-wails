import { osTypeAddress } from './os-click.js'

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function hostOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** 주소창에 실제 키로 입력해 연다. Playwright page.goto는 쓰지 않는다. */
export async function openUrl(page, url, timeout = 30000, pid) {
  const want = hostOf(url)
  const end = Date.now() + timeout
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!(await osTypeAddress(pid, url))) throw new Error(`주소 입력 실패: ${url}`)
    while (Date.now() < end) {
      const landed = page.url() || ''
      if (want && hostOf(landed) === want) {
        await page.waitForLoadState('domcontentloaded', { timeout: Math.max(1000, end - Date.now()) }).catch(() => {})
        return
      }
      if (landed && !landed.startsWith('about:') && hostOf(landed) && hostOf(landed) !== want && Date.now() + 800 < end) break
      await sleep(150)
    }
  }
  throw new Error(`주소 이동 실패: ${url}`)
}
