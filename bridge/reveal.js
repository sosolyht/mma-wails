import { touchSwipe } from './touch.js'

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function viewOf(page) {
  const vp = page.viewportSize?.()
  if (vp?.width >= 2 && vp?.height >= 2) return vp
  return { width: 360, height: 740 }
}

/** 요소가 화면 가운데 근처에 올 때까지 휠·스와이프한다. */
export async function revealHandle(page, handle, mobile, signal) {
  if (!handle) return
  const vp = viewOf(page)
  for (let i = 0; i < 8; i++) {
    if (signal?.aborted) return
    const box = await handle.boundingBox().catch(() => null)
    if (!box) return
    const onScreen = box.y >= 0 && box.y + box.height <= vp.height && box.x >= 0 && box.x + Math.min(box.width, 8) <= vp.width
    if (onScreen) return
    const mid = box.y + box.height / 2
    const dy = mid < vp.height / 2 ? -Math.min(520, Math.max(180, vp.height / 2 - mid)) : Math.min(520, Math.max(180, mid - vp.height / 2))
    if (mobile) {
      const x = vp.width * 0.5
      const y = vp.height * 0.62
      const ok = await touchSwipe(page, x, y, dy, signal, 4000)
      if (!ok) await touchSwipe(page, x, y, dy, signal, 4000)
    } else {
      await page.mouse.move(vp.width * 0.5, vp.height * 0.5).catch(() => {})
      await page.mouse.wheel(0, dy).catch(() => {})
    }
    await wait(140)
  }
}
