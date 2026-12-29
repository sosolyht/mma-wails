import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mulberry32 } from './humanize.js'
import { addressText } from './open-url.js'
import { DEFAULT_KEYWORDS } from './keywords.js'
import { personaKeyword, personaStay, rollPersona } from './persona.js'
import { placeVisitList } from './warm.js'

test('세션마다 상황과 버릇이 섞여 나온다', () => {
  const rng = mulberry32(7)
  const all = Array.from({ length: 400 }, () => rollPersona(rng))
  assert.equal(new Set(all.map((p) => p.situation)).size, 22)
  assert.ok(new Set(all.map((p) => `${p.person}${p.mood}${p.style}${p.typist}`)).size > 200)
  assert.ok(new Set(all.map((p) => p.paceMul)).size > 300)
  for (const p of all) {
    assert.ok(p.thinkMin < p.thinkMax)
    assert.ok(p.typeDelayMin < p.typeDelayMax)
    assert.ok(p.arriveBursts[0] <= p.arriveBursts[1])
    assert.ok(p.searchBursts[0] <= p.searchBursts[1])
    const [lo, hi] = personaStay(p, 12, 55)
    assert.ok(lo >= 12 && hi <= 55 && lo <= hi)
    assert.ok(DEFAULT_KEYWORDS.includes(personaKeyword(rng, p, DEFAULT_KEYWORDS)))
    const visit = placeVisitList(rng, ['home', 'photo', 'review', 'information'], p)
    assert.equal(visit[0], 'home')
    assert.ok(visit.every((t, i) => i === 0 || t !== visit[i - 1]))
  }
})

test('급한 사람은 꼼꼼한 사람보다 빨리 움직인다', () => {
  const rng = mulberry32(11)
  const all = Array.from({ length: 600 }, () => rollPersona(rng))
  const avg = (name) => {
    const xs = all.filter((p) => p.situation === name).map((p) => p.paceMul)
    return xs.reduce((a, b) => a + b, 0) / xs.length
  }
  assert.ok(avg('문이 잠겨 급함') < avg('후기 꼼꼼히 확인'))
})

test('주소창에는 사람이 치듯 짧게 넣는다', () => {
  assert.equal(addressText('https://m.naver.com/'), 'm.naver.com')
  assert.equal(addressText('https://www.google.com/?hl=ko'), 'www.google.com/?hl=ko')
  assert.equal(addressText('https://a.com/s?q=' + encodeURIComponent('도어락 교체')), 'a.com/s?q=도어락 교체')
  assert.equal(addressText('https://a.com/s?q=a%26b'), 'a.com/s?q=a%26b')
})
