// 헤드 모드 Chromium 창을 주 모니터 작업 영역에 타일로 배치 (겹침 방지).
import { execFileSync } from 'node:child_process'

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

/** @param {import('playwright-core').Page} page @param {object} bounds */
export async function applyWindowBounds(page, bounds) {
  if (!page || page.isClosed?.()) return false
  let client
  try {
    client = await page.context().newCDPSession(page)
    const { windowId } = await client.send('Browser.getWindowForTarget')
    if (!windowId) return false
    // maximized와 left/top/width는 같이 못 씀 → 먼저 normal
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
  let ok = 0
  for (let i = 0; i < list.length; i++) {
    const bounds = tileBounds(list.length, i, area)
    if (await applyWindowBounds(list[i], bounds)) ok++
  }
  return ok
}
