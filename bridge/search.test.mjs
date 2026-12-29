import assert from 'node:assert/strict'
import { test } from 'node:test'
import { onMainSearchTab, searchLanded, searchState } from './humanize.js'

const naver = (q) => `https://m.search.naver.com/search.naver?${q}`
const enc = encodeURIComponent

test('통합검색 결과에 같은 검색어로 도착해야 한다', () => {
  assert.equal(searchLanded('naver', naver(`where=m&query=${enc('일산 도어락')}`), '일산 도어락'), true)
  assert.equal(searchLanded('naver', naver('where=m&ssc=tab.m.all&query=일산+도어락'), '일산 도어락'), true)
  assert.equal(searchLanded('naver', `https://search.naver.com/search.naver?where=nexearch&ssc=tab.nx.all&query=${enc('열쇠')}`, '열쇠'), true)
  assert.equal(searchLanded('google', `https://www.google.com/search?q=${enc('열쇠')}`, '열쇠'), true)
})

test('다른 탭이나 다른 검색어는 도착으로 보지 않는다', () => {
  assert.equal(onMainSearchTab('naver', naver('ssc=tab.m_blog.all&query=a')), false)
  assert.equal(onMainSearchTab('naver', naver('where=m_image&query=a')), false)
  assert.equal(onMainSearchTab('google', 'https://www.google.com/search?q=a&udm=2'), false)
  assert.equal(searchLanded('naver', naver(`ssc=tab.m_blog.all&query=${enc('일산 도어락')}`), '일산 도어락'), false)
  assert.equal(searchLanded('naver', naver(`where=m&query=${enc('일산 도어락이전')}`), '일산 도어락'), false)
  assert.equal(searchLanded('naver', 'https://m.naver.com/', '일산 도어락'), false)
  assert.deepEqual(searchState('naver', naver('ssc=tab.m_cafe.all&query=a+b')), { host: 'm.search.naver.com', query: 'a b', tab: 'tab.m_cafe.all' })
})
