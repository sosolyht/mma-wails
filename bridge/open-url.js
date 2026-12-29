/** 창 포커스를 건드리지 않고 브라우저 안에서 주소를 연다. */
export async function openUrl(page, url, timeout = 30000) {
  const cdp = await page.context().newCDPSession(page)
  let timer
  const loaded = page.waitForEvent('domcontentloaded', { timeout })
  loaded.catch(() => {})
  try {
    const nav = cdp.send('Page.navigate', { url, transitionType: 'typed' })
    const out = await Promise.race([
      nav,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timeout ${timeout}ms exceeded`)), timeout)
      }),
    ])
    if (out.errorText === 'net::ERR_ABORTED') throw new Error('Navigation interrupted by another navigation')
    if (out.errorText) throw new Error(out.errorText)
    if (out.loaderId) await loaded
  } finally {
    clearTimeout(timer)
    await cdp.detach().catch(() => {})
  }
}
