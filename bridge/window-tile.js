// 헤드 모드 Chromium: 앞 N개는 타일(확인용), 나머지는 최소화 없이 뒤에 캐스케이드.
import { execFileSync } from 'node:child_process'

/** 타일로 크게 보여줄 최대 창 수 */
export const TILE_FRONT = 9

/** @returns {{ x: number, y: number, width: number, height: number }} */
export function primaryWorkArea() {
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        'Add-Type -AssemblyName System.Windows.Forms; $w=[System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; Write-Output \"$($w.X),$($w.Y),$($w.Width),$($w.Height)\"',
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 },
    )
    const [x, y, width, height] = String(out).trim().split(',').map(Number)
    if (width > 200 && height > 200) return { x: x || 0, y: y || 0, width, height }
  } catch { /* */ }
  return { x: 0, y: 0, width: 1920, height: 1080 }
}

/** @param {number} n @param {number} i @param {{ x: number, y: number, width: number, height: number }} area */
export function tileBounds(n, i, area) {
  const count = Math.max(1, n)
  const cols = Math.ceil(Math.sqrt(count))
  const rows = Math.ceil(count / cols)
  const col = i % cols
  const row = Math.floor(i / cols)
  const width = Math.max(320, Math.floor(area.width / cols))
  const height = Math.max(240, Math.floor(area.height / rows))
  return {
    left: area.x + col * width,
    top: area.y + row * height,
    width,
    height,
    windowState: 'normal',
  }
}

/** 뒤에 깔 창 — 최소화 없이 오프셋만 줘 계단식으로. */
export function cascadeBounds(i, area) {
  const step = 28
  const wrap = 36
  const col = i % wrap
  const row = Math.floor(i / wrap)
  const width = Math.max(640, Math.floor(area.width * 0.78))
  const height = Math.max(480, Math.floor(area.height * 0.78))
  const maxLeft = Math.max(area.x, area.x + area.width - width - 8)
  const maxTop = Math.max(area.y, area.y + area.height - height - 8)
  return {
    left: Math.min(maxLeft, area.x + 36 + col * step + row * 10),
    top: Math.min(maxTop, area.y + 36 + col * step + row * step),
    width,
    height,
    windowState: 'normal',
  }
}

/** @param {import('playwright-core').Page} page @param {object} bounds */
export async function applyWindowBounds(page, bounds) {
  if (!page || page.isClosed?.()) return false
  let client
  try {
    client = await page.context().newCDPSession(page)
    const { windowId } = await client.send('Browser.getWindowForTarget')
    if (!windowId) return false
    await client.send('Browser.setWindowBounds', {
      windowId,
      bounds: { windowState: 'normal' },
    }).catch(() => {})
    await client.send('Browser.setWindowBounds', { windowId, bounds })
    return true
  } catch {
    return false
  } finally {
    try { await client?.detach() } catch { /* */ }
  }
}

/**
 * @param {Iterable<{ context: any }>} sessions headed session.result 목록
 */
export async function arrangeHeadedWindows(sessions) {
  const list = []
  for (const s of sessions) {
    const ctx = s?.context
    if (!ctx) continue
    const page = ctx.pages?.()?.[0]
    if (!page || page.isClosed?.()) continue
    list.push(page)
  }
  if (!list.length) return 0

  const area = primaryWorkArea()
  const frontN = Math.min(list.length, TILE_FRONT)
  const front = list.slice(0, frontN)
  const back = list.slice(frontN)
  let ok = 0

  // 먼저 뒤쪽 깔기 → 그다음 타일을 앞으로
  for (let i = 0; i < back.length; i++) {
    if (await applyWindowBounds(back[i], cascadeBounds(i, area))) ok++
  }
  for (let i = 0; i < front.length; i++) {
    if (await applyWindowBounds(front[i], tileBounds(frontN, i, area))) {
      ok++
      try { await front[i].bringToFront() } catch { /* */ }
    }
  }
  return ok
}
