import assert from 'node:assert/strict'
import { test } from 'node:test'
import { finishWarmSession } from './warm.js'

function spies() {
  const calls = { wipe: 0, regen: 0, notes: [] }
  return {
    calls,
    wipe: async () => { calls.wipe++ },
    regen: async () => { calls.regen++ },
    note: (msg, fail) => { calls.notes.push([msg, !!fail]) },
  }
}

test('uses 0에서 done이면 1이 되고 삭제·재생성을 호출하지 않는다', async () => {
  const s = spies()
  const r = await finishWarmSession({
    lastResult: 'done', warm: {}, browserOpen: false, wipe: s.wipe, regen: s.regen, note: s.note,
  })
  assert.equal(r.warm.uses, 1)
  assert.equal(r.use, 1)
  assert.equal(r.retired, false)
  assert.equal(r.lastResult, 'done')
  assert.equal(s.calls.wipe, 0)
  assert.equal(s.calls.regen, 0)
  assert.equal(s.calls.notes[0][0], '정리 · 브라우저 데이터 유지 (1/6)')
})

test('skipped도 1 증가한다', async () => {
  const s = spies()
  const r = await finishWarmSession({
    lastResult: 'skipped', warm: { uses: 2 }, browserOpen: false, wipe: s.wipe, regen: s.regen, note: s.note,
  })
  assert.equal(r.warm.uses, 3)
  assert.equal(r.use, 3)
  assert.equal(s.calls.wipe, 0)
  assert.equal(s.calls.regen, 0)
})

test('uses 5에서 끝나면 삭제와 재생성을 한 번씩 호출하고 uses가 0이 된다', async () => {
  const s = spies()
  const r = await finishWarmSession({
    lastResult: 'done',
    warm: { uses: 5 },
    browserOpen: false,
    now: 1700000000,
    wipe: s.wipe,
    regen: s.regen,
    note: s.note,
  })
  assert.equal(r.warm.uses, 0)
  assert.equal(r.use, 6)
  assert.equal(r.retired, true)
  assert.equal(r.warm.reset, 'retired')
  assert.equal(r.warm.resetAt, 1700000000)
  assert.equal(s.calls.wipe, 1)
  assert.equal(s.calls.regen, 1)
  assert.equal(s.calls.notes[0][0], '정리 · 수명 종료 · 쿠키 삭제, 지문 재생성 완료')
})

test('브라우저가 열려 있으면 6이 되어도 초기화하지 않고, 다음 종료 때 초기화한다', async () => {
  const s = spies()
  const held = await finishWarmSession({
    lastResult: 'done', warm: { uses: 5 }, browserOpen: true, wipe: s.wipe, regen: s.regen, note: s.note,
  })
  assert.equal(held.warm.uses, 6)
  assert.equal(held.retired, false)
  assert.equal(s.calls.wipe, 0)
  assert.equal(s.calls.regen, 0)
  assert.equal(s.calls.notes[0][0], '정리 · 브라우저가 열려 있어 초기화를 미룸')

  const next = await finishWarmSession({
    lastResult: 'done', warm: held.warm, browserOpen: false, wipe: s.wipe, regen: s.regen, note: s.note,
  })
  assert.equal(next.warm.uses, 0)
  assert.equal(next.retired, true)
  assert.equal(s.calls.wipe, 1)
  assert.equal(s.calls.regen, 1)
})

test('재생성이 실패하면 uses가 유지되고 결과가 resetFailed가 된다', async () => {
  const s = spies()
  const r = await finishWarmSession({
    lastResult: 'done',
    warm: { uses: 5 },
    browserOpen: false,
    wipe: s.wipe,
    regen: async () => { throw new Error('키 없음') },
    note: s.note,
  })
  assert.equal(r.warm.uses, 6)
  assert.equal(r.retired, false)
  assert.equal(r.lastResult, 'resetFailed')
  assert.equal(s.calls.wipe, 1)
  assert.equal(s.calls.notes.at(-1)[0], '정리 · 지문 재생성 실패 (키 없음)')
  assert.equal(s.calls.notes.at(-1)[1], true)
})

test('기존 warm 필드가 보존된다', async () => {
  const s = spies()
  const warm = {
    seconds: 420,
    actionCount: 11,
    targetsHit: 1,
    lastAt: 1797292800,
    lastResult: 'done',
    uses: 'bad',
  }
  const r = await finishWarmSession({
    lastResult: 'done', warm, browserOpen: false, wipe: s.wipe, regen: s.regen, note: s.note,
  })
  assert.equal(r.warm.seconds, 420)
  assert.equal(r.warm.actionCount, 11)
  assert.equal(r.warm.targetsHit, 1)
  assert.equal(r.warm.lastAt, 1797292800)
  assert.equal(r.warm.uses, 1)
  assert.equal(r.warm.lastResult, 'done')
})
