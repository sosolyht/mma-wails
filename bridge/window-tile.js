// 헤드 모드 Chromium: 지문 창 크기(가로·세로)는 그대로 두고 위치만 테트리스(선반) 배치.
// 작업 영역에 안 들어가는 창은 최소화 없이 뒤에 캐스케이드(좌표만).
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

/**
 * 창 크기는 유지한 채 선반 패킹. 들어가는 것만 front, 나머지는 back 인덱스.
 * @param {{ w: number, h: number }[]} sizes
 * @param {{ x: number, y: number, width: number, height: number }} area
 * @returns {{ front: { i: number, left: number, top: number }[], back: number[] }}
 */
export function packTetris(sizes, area) {
  const front = []
  const back = []
  let x = area.x
  let y = area.y
  let rowH = 0
  const right = area.x + area.width
  const bottom = area.y + area.height

  for (let i = 0; i < sizes.length; i++) {
    const w = Math.max(1, Number(sizes[i]?.w) || 400)
    const h = Math.max(1, Number(sizes[i]?.h) || 300)
    if (x > area.x && x + w > right) {
      x = area.x
      y += rowH
      rowH = 0
    }
    if (y + h > bottom || (x === area.x && w > area.width && y + h > bottom)) {
      // 이 칸부터는 앞에 못 넣음
      for (let j = i; j < sizes.length; j++) back.push(j)
      break
    }
    // 한 창이 화면보다 넓으면 모서리만 맞춤(크기는 안 줄임)
    const left = Math.min(x, Math.max(area.x, right - w))
    const top = Math.min(y, Math.max(area.y, bottom - h))
    front.push({ i, left, top })
    x = left + w
    rowH = Math.max(rowH, h)
  }
  return { front, back }
}

/** 뒤쪽 캐스케이드 — 크기 변경 없음, 좌표만. */
export function cascadePos(i, area) {
  const step = 28
  const wrap = 36
  const col = i % wrap
  const row = Math.floor(i / wrap)
  return {
    left: area.x + 36 + col * step + row * 10,
    top: area.y + 36 + col * step + row * step,
  }
}

/** 위치만 이동. width/height는 CDP에 안 넘겨 지문 크기 유지. */
export async function moveWindow(page, left, top) {
  if (!page || page.isClosed?.()) return null
  let client
  try {
    client = await page.context().newCDPSession(page)
    const { windowId } = await client.send('Browser.getWindowForTarget')
    if (!windowId) return null
    await client.send('Browser.setWindowBounds', {
      windowId,
      bounds: { windowState: 'normal' },
    }).catch(() => {})
    const cur = await client.send('Browser.getWindowBounds', { windowId })
    const w = cur?.bounds?.width
    const h = cur?.bounds?.height
    await client.send('Browser.setWindowBounds', {
      windowId,
      bounds: { left: Math.round(left), top: Math.round(top) },
    })
    return { width: w, height: h }
  } catch {
    return null
  } finally {
    try { await client?.detach() } catch { /* */ }
  }
}

async function readSize(page) {
  if (!page || page.isClosed?.()) return { w: 800, h: 600 }
  let client
  try {
    client = await page.context().newCDPSession(page)
    const { windowId } = await client.send('Browser.getWindowForTarget')
    const { bounds } = await client.send('Browser.getWindowBounds', { windowId })
    return {
      w: Math.max(100, Number(bounds?.width) || 800),
      h: Math.max(100, Number(bounds?.height) || 600),
    }
  } catch {
    return { w: 800, h: 600 }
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
  const sizes = []
  for (const page of list) sizes.push(await readSize(page))

  const { front, back } = packTetris(sizes, area)
  let ok = 0

  for (let b = 0; b < back.length; b++) {
    const i = back[b]
    const pos = cascadePos(b, area)
    if (await moveWindow(list[i], pos.left, pos.top)) ok++
  }
  for (const f of front) {
    if (await moveWindow(list[f.i], f.left, f.top)) {
      ok++
      try { await list[f.i].bringToFront() } catch { /* */ }
    }
  }
  return ok
}
