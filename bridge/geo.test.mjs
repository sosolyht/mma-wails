import assert from 'node:assert/strict'
import { test } from 'node:test'
import { geoNear } from './proxy-probe.js'

test('좌표는 프록시 위치 근처로만 흩어진다', () => {
  const rng = () => 0.8
  const pos = geoNear({ lat: 35.1796, lon: 129.0756 }, rng)
  assert.ok(pos)
  assert.ok(Math.abs(pos.latitude - 35.1796) < 0.03)
  assert.ok(Math.abs(pos.longitude - 129.0756) < 0.03)
  assert.notEqual(pos.latitude, 37.5665)
  assert.notEqual(pos.longitude, 126.978)
})

test('좌표가 없으면 서울시청을 쓰지 않는다', () => {
  assert.equal(geoNear({ city: 'Busan' }, () => 0.5), null)
  assert.equal(geoNear(null, () => 0.5), null)
})
