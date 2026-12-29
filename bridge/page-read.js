const sessions = new WeakMap()
const worlds = new WeakMap()

const CSS_PATH = `function cssPath(el) {
  const parts = []
  let node = el
  while (node && node.nodeType === 1 && parts.length < 16) {
    let i = 1
    let sib = node.previousElementSibling
    while (sib) { i += 1; sib = sib.previousElementSibling }
    parts.unshift(node.tagName.toLowerCase() + ':nth-child(' + i + ')')
    node = node.parentElement
  }
  return parts.join('>')
}`

async function sessionOf(page) {
  let pending = sessions.get(page)
  if (!pending) {
    pending = page.context().newCDPSession(page)
    sessions.set(page, pending)
  }
  return pending
}

async function worldOf(page, fresh) {
  if (!fresh && worlds.has(page)) return worlds.get(page)
  const cdp = await sessionOf(page)
  await cdp.send('Page.enable').catch(() => {})
  const tree = await cdp.send('Page.getFrameTree')
  const frameId = tree.frameTree.frame.id
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
    frameId,
    worldName: 'mma-read',
    grantUniveralAccess: false,
  })
  worlds.set(page, executionContextId)
  return executionContextId
}

async function isolated(page, expression) {
  const cdp = await sessionOf(page)
  const run = async (fresh) => {
    const contextId = await worldOf(page, fresh)
    const out = await cdp.send('Runtime.evaluate', {
      expression,
      contextId,
      returnByValue: true,
      awaitPromise: true,
    })
    if (out.exceptionDetails) {
      throw new Error(out.exceptionDetails.text || 'isolated evaluate')
    }
    return out.result?.value
  }
  try {
    return await run(false)
  } catch {
    worlds.delete(page)
    return run(true)
  }
}

/** 목록·상세 판정은 페이지 메인 월드가 아니라 격리 월드에서 읽는다. */
export async function readPage(page, fn, arg) {
  if (typeof page?.context !== 'function') {
    return arg === undefined ? page.evaluate(fn) : page.evaluate(fn, arg)
  }
  const payload = arg === undefined ? '' : JSON.stringify(arg)
  return isolated(page, `(${fn})(${payload})`)
}

export async function findElement(page, finder, arg) {
  if (typeof page?.context !== 'function') {
    const handle = await page.evaluateHandle(finder, arg).catch(() => null)
    const el = handle?.asElement?.()
    if (!el) await handle?.dispose?.().catch(() => {})
    return el || null
  }
  const payload = arg === undefined ? '' : JSON.stringify(arg)
  const path = await isolated(page, `(() => {
    ${CSS_PATH}
    const el = (${finder})(${payload})
    return el ? cssPath(el) : ''
  })()`)
  if (!path) return null
  return page.locator(path).elementHandle({ timeout: 2500 }).catch(() => null)
}
