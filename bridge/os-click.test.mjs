import { windowClickPoint } from './os-click.js'

const bounds = { width: 400, height: 800 }
const vp = { width: 400, height: 740 }
const box = { x: 20, y: 100, width: 200, height: 40 }
const pt = windowClickPoint(bounds, vp, box, 0.5, 0.5)
if (pt.x !== 120 || pt.y !== 180 || pt.w !== 400 || pt.h !== 800) {
  throw new Error(`point ${JSON.stringify(pt)}`)
}
console.log('ok')
