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

export async function touchTap(page, x, y, signal, timeoutMs = 2500) {
  const run = async () => {
    const cdp = await cdpOf(page)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x, y, id: 0 }],
    })
    await wait(jitter(35, 90), signal)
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

export async function touchSwipe(page, x, y, dy, signal, timeoutMs = 2500) {
  const run = async () => {
    const cdp = await cdpOf(page)
    const steps = 6
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x, y, id: 0 }],
    })
    for (let i = 1; i <= steps; i++) {
      await wait(jitter(16, 40), signal)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: y - (dy * i) / steps, id: 0 }],
      })
    }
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
