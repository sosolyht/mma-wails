const cdpByPage = new WeakMap()

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const e = new Error('중지됨')
      e.name = 'AbortError'
      reject(e)
      return
    }
    const t = setTimeout(resolve, ms)
    const onAbort = () => {
      clearTimeout(t)
      const e = new Error('중지됨')
      e.name = 'AbortError'
      reject(e)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function jitter(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1))
}

async function cdpOf(page) {
  let pending = cdpByPage.get(page)
  if (!pending) {
    pending = page.context().newCDPSession(page)
    cdpByPage.set(page, pending)
  }
  return pending
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n))
}

function viewOf(page) {
  const vp = page.viewportSize?.()
  if (vp?.width >= 2 && vp?.height >= 2) return vp
  return { width: 360, height: 740 }
}

function ease(t) {
  return t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2
}

function finger(x, y, t, id = 0) {
  const press = 0.35 + 0.45 * Math.sin(Math.PI * t)
  return {
    x,
    y,
    id,
    radiusX: 8 + press * 6,
    radiusY: 10 + press * 7,
    force: 0.25 + press * 0.45,
    rotationAngle: (Math.random() - 0.5) * 8,
  }
}

export async function touchTap(page, x, y, signal, timeoutMs = 2500) {
  const run = async () => {
    const cdp = await cdpOf(page)
    const vp = viewOf(page)
    const x0 = clamp(x, 1, vp.width - 1)
    const y0 = clamp(y, 1, vp.height - 1)
    const roll = Math.random()
    const steps = roll < 0.22 ? 0 : roll < 0.72 ? 1 : 2
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [finger(x0, y0, 0.15 + Math.random() * 0.2)],
    })
    await wait(jitter(12, 58), signal)
    for (let i = 0; i < steps; i++) {
      const dist = 0.35 + Math.random() * 2.85
      const ang = Math.random() * Math.PI * 2
      const px = clamp(x0 + Math.cos(ang) * dist, 1, vp.width - 1)
      const py = clamp(y0 + Math.sin(ang) * dist, 1, vp.height - 1)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [finger(px, py, 0.35 + Math.random() * 0.4)],
      })
      await wait(jitter(8, 46), signal)
    }
    await wait(jitter(16, 78), signal)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
    return true
  }
  return Promise.race([
    run().catch(() => false),
    wait(timeoutMs, signal).then(() => false, () => false),
  ])
}

export async function touchSwipe(page, x, y, dy, signal, timeoutMs = 4000) {
  const run = async () => {
    const cdp = await cdpOf(page)
    const vp = viewOf(page)
    let x0 = clamp(x, 1, vp.width - 1)
    let y0 = clamp(y, 1, vp.height - 1)
    let y1 = clamp(y0 - dy, 1, vp.height - 1)
    if (Math.abs(y0 - y1) < 80) {
      y0 = dy >= 0 ? clamp(vp.height * 0.78, 1, vp.height - 1) : clamp(vp.height * 0.28, 1, vp.height - 1)
      y1 = clamp(y0 - dy, 1, vp.height - 1)
    }
    const dist = Math.abs(y1 - y0)
    const steps = Math.max(14, Math.min(26, Math.round(dist / 16)))
    const drift = (Math.random() - 0.5) * Math.min(36, vp.width * 0.12)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [finger(x0, y0, 0)],
    })
    for (let i = 1; i <= steps; i++) {
      const t = ease(i / steps)
      const px = clamp(x0 + drift * t + (Math.random() - 0.5) * 2.2, 1, vp.width - 1)
      const py = clamp(y0 + (y1 - y0) * t, 1, vp.height - 1)
      await wait(jitter(12, 24), signal)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [finger(px, py, i / steps)],
      })
    }
    await wait(jitter(20, 48), signal)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
    return true
  }
  const first = await Promise.race([
    run().catch(() => false),
    wait(timeoutMs, signal).then(() => false, () => false),
  ])
  if (first) return true
  return Promise.race([
    run().catch(() => false),
    wait(timeoutMs, signal).then(() => false, () => false),
  ])
}

async function once(run, signal, timeoutMs) {
  const first = await Promise.race([
    run().catch(() => false),
    wait(timeoutMs, signal).then(() => false, () => false),
  ])
  if (first) return true
  return Promise.race([
    run().catch(() => false),
    wait(timeoutMs, signal).then(() => false, () => false),
  ])
}

/** 한 손가락을 (x0,y0)에서 (x1,y1)로 끈다. */
export async function touchDrag(page, x0, y0, x1, y1, signal, timeoutMs = 4000) {
  const run = async () => {
    const cdp = await cdpOf(page)
    const vp = viewOf(page)
    const ax = clamp(x0, 1, vp.width - 1)
    const ay = clamp(y0, 1, vp.height - 1)
    const bx = clamp(x1, 1, vp.width - 1)
    const by = clamp(y1, 1, vp.height - 1)
    const dist = Math.hypot(bx - ax, by - ay)
    const steps = Math.max(12, Math.min(24, Math.round(dist / 14)))
    const wobble = (Math.random() - 0.5) * 6
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [finger(ax, ay, 0)],
    })
    for (let i = 1; i <= steps; i++) {
      const t = ease(i / steps)
      const px = clamp(ax + (bx - ax) * t + wobble * Math.sin(Math.PI * t), 1, vp.width - 1)
      const py = clamp(ay + (by - ay) * t, 1, vp.height - 1)
      await wait(jitter(12, 22), signal)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [finger(px, py, i / steps)],
      })
    }
    await wait(jitter(16, 40), signal)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    return true
  }
  return once(run, signal, timeoutMs)
}

/** dx가 음수면 손가락이 왼쪽으로 간다. */
export async function touchSwipeX(page, x, y, dx, signal, timeoutMs = 4000) {
  const vp = viewOf(page)
  const x1 = clamp(x + dx, 8, vp.width - 8)
  return touchDrag(page, x, y, x1, y + (Math.random() - 0.5) * 10, signal, timeoutMs)
}

/** 두 손가락을 벌리면 확대, 모으면 축소. */
export async function touchPinch(page, cx, cy, zoomIn, signal, timeoutMs = 4000) {
  const run = async () => {
    const cdp = await cdpOf(page)
    const vp = viewOf(page)
    const x = clamp(cx, 40, vp.width - 40)
    const y = clamp(cy, 40, vp.height - 40)
    const near = 22 + Math.floor(Math.random() * 10)
    const far = near + 56 + Math.floor(Math.random() * 36)
    const from = zoomIn ? near : far
    const to = zoomIn ? far : near
    const steps = 10 + Math.floor(Math.random() * 5)
    const pair = (span, t) => [
      finger(clamp(x - span, 1, vp.width - 1), clamp(y - span * 0.15, 1, vp.height - 1), t, 0),
      finger(clamp(x + span, 1, vp.width - 1), clamp(y + span * 0.15, 1, vp.height - 1), t, 1),
    ]
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pair(from, 0) })
    for (let i = 1; i <= steps; i++) {
      const t = ease(i / steps)
      await wait(jitter(16, 28), signal)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: pair(from + (to - from) * t, i / steps),
      })
    }
    await wait(jitter(20, 48), signal)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    return true
  }
  return once(run, signal, timeoutMs)
}
