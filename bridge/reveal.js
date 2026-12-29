import { readPage } from './page-read.js'
import { touchSwipe } from './touch.js'

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function viewOf(page) {
  const vp = page.viewportSize?.()
  if (vp?.width >= 2 && vp?.height >= 2) return vp
  return readPage(page, () => ({ width: innerWidth, height: innerHeight })).catch(() => ({ width: 360, height: 740 }))
}

/** 요소가 화면 안에 들어올 때까지 휠·스와이프한다. */
export async function revealHandle(page, handle, mobile, signal) {
  if (!handle) return
  let box = await handle.boundingBox().catch(() => null)
  if (!box) return
  const vp = await viewOf(page)
  for (let i = 0; i < 10; i++) {
    if (signal?.aborted) return
    const mid = box.y + box.height / 2
    const fits = box.y >= 0 && box.y + box.height <= vp.height
    if (fits || (box.height > vp.height * 0.8 && mid > 0 && mid < vp.height)) return
    const gap = mid - vp.height / 2
    const dy = Math.sign(gap) * Math.min(vp.height * 0.6, Math.max(120, Math.abs(gap)))
    if (mobile) {
      const y = vp.height * (dy > 0 ? 0.75 : 0.25)
      await touchSwipe(page, vp.width * 0.5, y, dy, signal, 4000)
    } else {
      await Promise.race([
        page.mouse.move(vp.width * 0.5, vp.height * 0.5).then(() => page.mouse.wheel(0, dy)).catch(() => {}),
        wait(2500),
      ])
    }
    await wait(180)
    const next = await handle.boundingBox().catch(() => null)
    if (!next || Math.abs(next.y - box.y) < 1) return
    box = next
  }
}
