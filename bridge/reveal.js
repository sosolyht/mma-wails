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

function inView(box, vp) {
  const top = 72
  const bottom = vp.height - 24
  const mid = box.y + box.height / 2
  return mid >= top && mid <= bottom && box.y + box.height > top && box.y < bottom
}

async function swipePoint(page, vp) {
  const box = await page.locator('#_list_scroll_container').first().boundingBox({ timeout: 800 }).catch(() => null)
  if (box && box.width >= 40 && box.height >= 80) {
    return {
      x: box.x + box.width / 2,
      y: box.y + Math.min(box.height * 0.72, box.height - 24),
    }
  }
  return { x: vp.width * 0.5, y: vp.height * 0.72 }
}

/** 요소가 화면 안에 들어올 때까지 휠·스와이프한다. 목록에 먼저 그려진 카드는 화면 밖에 있을 수 있다. */
export async function revealHandle(page, handle, mobile, signal) {
  if (!handle) return
  let box = await handle.boundingBox().catch(() => null)
  if (!box) return
  const vp = await viewOf(page)
  for (let i = 0; i < 48; i++) {
    if (signal?.aborted) return
    if (inView(box, vp)) return
    const mid = box.y + box.height / 2
    const gap = mid - vp.height / 2
    const dy = Math.sign(gap || 1) * Math.min(vp.height * 0.6, Math.max(120, Math.abs(gap)))
    if (mobile) {
      const at = await swipePoint(page, vp)
      await touchSwipe(page, at.x, at.y, dy, signal, 4000)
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
