import { between, checkAbort, sleep } from './humanize.js'
import { findElement, readPage } from './page-read.js'
import { revealHandle } from './reveal.js'
import { touchDrag, touchPinch, touchSwipe, touchSwipeX, touchTap } from './touch.js'

function viewOf(page) {
  const vp = page.viewportSize?.()
  if (vp?.width >= 2 && vp?.height >= 2) return vp
  return { width: 360, height: 740 }
}

async function tapHandle(human, handle, signal) {
  if (!handle) return false
  await revealHandle(human.page, handle, true, signal)
  const ok = await human.click(handle, { waitForSelector: 2500, noWaitAfter: true, timeoutMs: 8000 })
  await handle.dispose().catch(() => {})
  return ok
}

async function mapRect(page) {
  return readPage(page, () => {
    const canvas = document.querySelector('canvas.mapboxgl-canvas')
    if (!canvas) return null
    const r = canvas.getBoundingClientRect()
    const left = Math.max(r.left, 10)
    const right = Math.min(r.right, innerWidth - 10)
    const top = Math.max(r.top, 96)
    const bottom = Math.min(r.bottom, innerHeight - 88)
    if (right - left < 140 || bottom - top < 72) return null
    const x = left + (right - left) * 0.42
    const y = top + Math.min(bottom - top, 180) * 0.45
    const hit = document.elementFromPoint(x, y)
    if (!hit || hit.closest('button, a, [role="button"]')) return null
    if (!canvas.contains(hit) && hit !== canvas) return null
    return { x, y, w: right - left, h: bottom - top }
  }).catch(() => null)
}

async function showMap(page, rng, signal) {
  for (let i = 0; i < 5; i++) {
    checkAbort(signal)
    const rect = await mapRect(page)
    if (rect) return rect
    const vp = viewOf(page)
    await touchSwipe(page, vp.width * 0.5, vp.height * 0.7, between(rng, 160, 280), signal)
    await sleep(280, signal)
  }
  return mapRect(page)
}

async function lookAtMap(page, rng, signal) {
  const rect = await showMap(page, rng, signal)
  if (!rect) return false
  const moves = between(rng, 1, 3)
  for (let i = 0; i < moves; i++) {
    checkAbort(signal)
    const now = (await mapRect(page)) || rect
    if (rng() < 0.55) {
      const dx = (rng() < 0.5 ? -1 : 1) * between(rng, 48, 110)
      const dy = (rng() < 0.5 ? -1 : 1) * between(rng, 28, 80)
      await touchDrag(page, now.x, now.y, now.x + dx, now.y + dy, signal)
    } else {
      await touchPinch(page, now.x, now.y, rng() < 0.55, signal)
    }
    await sleep(between(rng, 500, 1400), signal)
  }
  return true
}

async function photoOpen(page) {
  return readPage(page, () => /현재 이미지|전체 이미지/.test(document.body?.innerText || '')).catch(() => false)
}

async function closePhoto(human, signal) {
  const page = human.page
  if (!(await photoOpen(page))) return true
  const back = await findElement(page, () => {
    const nodes = [...document.querySelectorAll('button, a, [role="button"]')]
    return nodes.find((el) => {
      const label = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`.replace(/\s+/g, '')
      const r = el.getBoundingClientRect()
      return /나가기|뒤로|닫기/.test(label) && r.width > 8 && r.height > 8 && r.top < 90 && r.left < 90
    }) || null
  }).catch(() => null)
  if (back) await tapHandle(human, back, signal)
  if (await photoOpen(page)) {
    const vp = viewOf(page)
    await touchTap(page, 22, 28, signal)
    await sleep(500, signal)
  }
  if (await photoOpen(page)) {
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {})
    await sleep(400, signal)
  }
  return !(await photoOpen(page))
}

async function browsePhotos(human, rng, signal) {
  const page = human.page
  let thumb = null
  for (let i = 0; i < 4 && !thumb; i++) {
    checkAbort(signal)
    thumb = await findElement(page, () => {
      const links = [...document.querySelectorAll('a.place_thumb')]
      return links.find((el) => {
        const r = el.getBoundingClientRect()
        return r.width >= 72 && r.height >= 72 && r.top > 110 && r.bottom < innerHeight - 16 && r.left >= 0
      }) || null
    }).catch(() => null)
    if (thumb) break
    const vp = viewOf(page)
    await touchSwipe(page, vp.width * 0.5, vp.height * 0.68, 220, signal)
    await sleep(300, signal)
  }
  if (!thumb) return false
  await tapHandle(human, thumb, signal)
  await sleep(700, signal)
  if (!(await photoOpen(page))) return false
  const vp = viewOf(page)
  const swipes = between(rng, 2, 4)
  for (let i = 0; i < swipes; i++) {
    checkAbort(signal)
    const next = rng() < 0.78
    const dx = next ? -between(rng, 140, 210) : between(rng, 140, 210)
    await touchSwipeX(page, next ? vp.width * 0.78 : vp.width * 0.22, vp.height * 0.48, dx, signal)
    await sleep(between(rng, 700, 1800), signal)
  }
  await closePhoto(human, signal)
  return true
}

async function expandIntro(human, signal) {
  const page = human.page
  const already = await readPage(page, () => {
    const open = [...document.querySelectorAll('[aria-expanded="true"]')].some((el) => /펼쳐|접기|소개/.test(el.textContent || ''))
    return open
  }).catch(() => false)
  if (already) return true
  const handle = await findElement(page, () => {
    const nodes = [...document.querySelectorAll('a, button, [role="button"]')]
    return nodes.find((el) => {
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim()
      const r = el.getBoundingClientRect()
      if (r.width < 20 || r.height < 12 || r.height > 64) return false
      if (/전화|길찾기|예약/.test(text)) return false
      return text.includes('펼쳐보기') || (el.getAttribute('aria-expanded') === 'false' && /소개|더보기|펼/.test(text))
    }) || null
  }).catch(() => null)
  if (!handle) return false
  const ok = await tapHandle(human, handle, signal)
  await sleep(450, signal)
  return ok
}

async function readSlowly(page, rng, signal, until) {
  const vp = viewOf(page)
  let n = 0
  while (n < 2 || Date.now() < until) {
    checkAbort(signal)
    const up = n > 0 && rng() < 0.18
    const roll = rng()
    const span = roll < 0.34 ? between(rng, 46, 110) : roll < 0.72 ? between(rng, 100, 210) : between(rng, 190, 340)
    const dy = up ? -Math.round(span * 0.6) : span
    await touchSwipe(page, vp.width * (0.38 + rng() * 0.24), vp.height * (0.48 + rng() * 0.22), dy, signal)
    n += 1
    if (n >= 2 && Date.now() >= until) break
    const rest = between(rng, 900, 2400)
    await sleep(Math.max(200, Math.min(rest, Math.max(200, until - Date.now()))), signal)
  }
}

/** 모바일 상세 탭. 지도는 밀거나 두 손가락으로 확대·축소하고, 사진은 열고 넘기며, 정보는 소개를 펼친 뒤 천천히 읽는다. */
export async function browseMobileTab(human, rng, tab, lo, hi, signal) {
  const page = human.page
  const started = Date.now()
  const budget = Math.max(4, between(rng, lo, hi)) * 1000
  if (tab === 'home' || tab === 'location') {
    await lookAtMap(page, rng, signal)
  } else if (tab === 'photo') {
    await browsePhotos(human, rng, signal)
  } else if (tab === 'information') {
    await expandIntro(human, signal)
    await readSlowly(page, rng, signal, Date.now() + Math.max(budget, 4000))
    return
  }
  const used = (Date.now() - started) / 1000
  const leftLo = Math.max(3, lo - used)
  const leftHi = Math.max(leftLo, hi - used)
  await human.read(leftLo, leftHi)
}
