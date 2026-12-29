import assert from 'node:assert/strict'
import { test } from 'node:test'
import { geoNear } from './proxy-probe.js'
import { allowLocation, waitPlaceListReady } from './warm.js'

function fakeContext() {
  const calls = []
  return {
    calls,
    setGeolocation: async (p) => calls.push(['set', p]),
    grantPermissions: async () => calls.push(['grant']),
  }
}

test('좌표가 있을 때만 위치 권한을 준다', async () => {
  const none = fakeContext()
  assert.equal(await allowLocation(none, { city: 'Busan' }, () => 0.5), false)
  assert.deepEqual(none.calls, [])

  const some = fakeContext()
  assert.equal(await allowLocation(some, { lat: 35.1, lon: 129.0 }, () => 0.5), true)
  assert.equal(some.calls[0][0], 'set')
  assert.equal(some.calls[1][0], 'grant')
})

test('빈 목록 문구가 보여도 목록이 뜰 때까지 기다린다', async () => {
  const start = Date.now()
  const page = { evaluate: async (fn) => (fn.toString().includes('>= 2') && !fn.toString().includes('innerText') ? Date.now() - start > 1800 : true) }
  assert.equal(await waitPlaceListReady(page, undefined, 5000), 'ok')
  const empty = { evaluate: async (fn) => fn.toString().includes('innerText') }
  assert.equal(await waitPlaceListReady(empty, undefined, 400), 'empty')
})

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
