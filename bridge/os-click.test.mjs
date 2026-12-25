import { clickHoldMs, clickPathSteps, viewClickPoint } from './os-click.js'

const view = { left: 8, top: 87, width: 412, height: 892 }
const near = viewClickPoint(view, 981, 2122, 130, 144)
const far = viewClickPoint(view, 981, 2122, 490, 824)
if (!near || Math.round(near.x) !== 63 || Math.round(near.y) !== 148) {
  throw new Error(`near ${JSON.stringify(near)}`)
}
if (!far || Math.round(far.x) !== 214 || Math.round(far.y) !== 433) {
  throw new Error(`far ${JSON.stringify(far)}`)
}
if (viewClickPoint(null, 981, 2122, 130, 144) !== null) {
  throw new Error('missing view')
}
const hold = clickHoldMs(() => 0.5)
if (hold < 80 || hold > 180) throw new Error(`hold ${hold}`)
const steps = clickPathSteps(() => 0)
if (steps < 8 || steps > 16) throw new Error(`steps ${steps}`)
console.log('ok')
