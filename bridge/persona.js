// 세션마다 상황·사람·기분·버릇을 따로 뽑아 섞는다.

const sit = (name, pace, stay, wander, opens, tabs, tabCount, words, place, community, back) =>
  ({ name, pace, stay, wander, opens, tabs, tabCount, words, place, community, back })

const SITUATIONS = [
  sit('문이 잠겨 급함', [0.55, 0.8], [0, 0.3], [0.3, 0.6], [1, 2], ['information', 'location', 'review'], [0, 2], /잠|안\s*열|개문|따기|비상/, 0.8, 0.2, 0.3),
  sit('열쇠를 두고 나옴', [0.6, 0.85], [0.05, 0.35], [0.35, 0.65], [1, 2], ['location', 'information', 'review'], [0, 2], /열쇠|두고|분실|잠/, 0.75, 0.25, 0.35),
  sit('배터리가 방전됨', [0.65, 0.9], [0.1, 0.4], [0.45, 0.75], [1, 3], ['information', 'review', 'feed'], [1, 2], /배터리|건전지|비상|먹통/, 0.45, 0.5, 0.45),
  sit('도어락이 먹통', [0.6, 0.9], [0.1, 0.4], [0.4, 0.7], [1, 3], ['review', 'information', 'location'], [1, 2], /먹통|에러|오류|고장|안\s*열/, 0.6, 0.45, 0.4),
  sit('도어락 교체 알아봄', [0.95, 1.3], [0.4, 0.8], [0.8, 1], [2, 4], ['photo', 'review', 'information'], [2, 4], /교체|설치|추천|순위/, 0.4, 0.5, 0.6),
  sit('가격 비교 중', [0.85, 1.15], [0.3, 0.65], [0.8, 1], [2, 5], ['information', 'review', 'feed'], [1, 3], /가격|비용|비교|저렴|견적|순위/, 0.65, 0.3, 0.75),
  sit('견적 알아보는 중', [0.9, 1.2], [0.35, 0.7], [0.7, 1], [2, 4], ['information', 'review', 'photo'], [2, 3], /설치|가격|교체|비용/, 0.7, 0.25, 0.7),
  sit('고장 원인 찾는 중', [0.8, 1.15], [0.35, 0.7], [0.7, 1], [2, 4], ['review', 'information', 'photo'], [1, 3], /고장|에러|오류|소음|삐/, 0.35, 0.6, 0.55),
  sit('소음이 신경 쓰임', [1, 1.3], [0.4, 0.75], [0.8, 1], [1, 3], ['review', 'feed', 'information'], [1, 3], /소음|삐|고장|오류/, 0.3, 0.65, 0.5),
  sit('비밀번호 문제 해결', [0.75, 1.05], [0.25, 0.6], [0.6, 0.9], [1, 3], ['information', 'review', 'feed'], [1, 2], /비밀번호|리셋|초기화/, 0.3, 0.6, 0.5),
  sit('카드키를 잃어버림', [0.75, 1.05], [0.2, 0.55], [0.55, 0.85], [1, 3], ['information', 'location', 'review'], [1, 2], /카드키|분실|변경|비밀번호/, 0.55, 0.4, 0.45),
  sit('이사 준비', [1, 1.35], [0.45, 0.85], [0.85, 1], [2, 4], ['photo', 'review', 'location'], [2, 4], /설치|교체|변경|추천|현관/, 0.55, 0.4, 0.5),
  sit('보안이 걱정됨', [1, 1.35], [0.5, 0.9], [0.8, 1], [2, 4], ['review', 'photo', 'information'], [2, 4], /보조키|잠금|스마트|추천|변경/, 0.45, 0.5, 0.55),
  sit('후기 꼼꼼히 확인', [1.1, 1.45], [0.6, 1], [0.8, 1], [1, 3], ['review', 'photo', 'feed'], [2, 4], /추천|순위|후기|비교|설치/, 0.7, 0.4, 0.45),
  sit('셀프 수리 시도', [0.95, 1.3], [0.5, 0.9], [0.85, 1], [2, 4], ['feed', 'review', 'photo'], [1, 3], /리셋|초기화|건전지|방법|고장/, 0.2, 0.75, 0.6),
  sit('신제품 알아봄', [1, 1.35], [0.45, 0.85], [0.85, 1], [2, 5], ['photo', 'feed', 'review'], [2, 4], /스마트|디지털|추천|순위/, 0.35, 0.65, 0.5),
  sit('임대 집 관리', [0.85, 1.15], [0.3, 0.6], [0.6, 0.9], [1, 3], ['information', 'location', 'review'], [1, 3], /설치|교체|수리|고장|가격/, 0.7, 0.25, 0.55),
  sit('사무실 문 문제', [0.75, 1.05], [0.2, 0.55], [0.5, 0.8], [1, 3], ['information', 'review', 'location'], [1, 2], /잠금|설치|고장|교체|카드키/, 0.7, 0.3, 0.45),
  sit('대충 확인만', [0.65, 0.9], [0, 0.25], [0.4, 0.7], [0, 2], ['information', 'photo'], [0, 1], /설치|교체|수리|가격/, 0.6, 0.3, 0.25),
  sit('가족 대신 알아봄', [0.95, 1.3], [0.4, 0.75], [0.7, 1], [2, 3], ['review', 'location', 'information'], [1, 3], /설치|교체|추천|수리|고장/, 0.6, 0.35, 0.6),
  sit('부모님 댁 설치', [1.05, 1.4], [0.5, 0.9], [0.8, 1], [2, 4], ['review', 'photo', 'location'], [2, 4], /설치|교체|추천|보조키/, 0.6, 0.35, 0.55),
  sit('그냥 구경', [0.9, 1.4], [0.2, 0.8], [0.9, 1], [1, 5], ['photo', 'feed', 'around'], [1, 4], /./, 0.3, 0.75, 0.35),
]

const PEOPLE = [
  { name: '20대', pace: 0.85, type: 0.8, typo: 0.8, skill: 0.9 },
  { name: '30대', pace: 0.95, type: 0.9, typo: 0.9, skill: 0.85 },
  { name: '40대', pace: 1.05, type: 1.05, typo: 1, skill: 0.7 },
  { name: '50대', pace: 1.2, type: 1.25, typo: 1.2, skill: 0.5 },
  { name: '60대 이상', pace: 1.35, type: 1.45, typo: 1.4, skill: 0.35 },
]

const TYPISTS = [
  { name: '타자 빠름', delay: [60, 140], typo: [0.01, 0.04] },
  { name: '타자 보통', delay: [100, 220], typo: [0.02, 0.07] },
  { name: '타자 서툼', delay: [170, 300], typo: [0.06, 0.13] },
  { name: '급하게 침', delay: [55, 120], typo: [0.07, 0.13] },
  { name: '한 글자씩 확인', delay: [150, 280], typo: [0.005, 0.03] },
  { name: '몰아치기', delay: [70, 160], typo: [0.03, 0.09], burst: true },
]

const MOODS = [
  { name: '집중', pace: 0.95, idle: 0.04 },
  { name: '여유', pace: 1.15, idle: 0.15 },
  { name: '산만', pace: 1.05, idle: 0.35 },
  { name: '피곤', pace: 1.3, idle: 0.25 },
  { name: '초조', pace: 0.8, idle: 0.03 },
  { name: '짜증', pace: 0.75, idle: 0.05 },
  { name: '느긋', pace: 1.25, idle: 0.2 },
  { name: '딴짓 중', pace: 1.1, idle: 0.4 },
  { name: '호기심', pace: 1, idle: 0.1 },
]

const STYLES = [
  { name: '비교형', back: 0.2, opens: 1, research: 0.35 },
  { name: '직진형', back: -0.2, opens: -1, research: 0.05 },
  { name: '탐구형', back: 0.05, opens: 1, research: 0.3 },
  { name: '망설임형', back: 0.15, opens: 0, research: 0.2 },
  { name: '훑어보기형', back: -0.05, opens: -1, research: 0.15 },
]

const SCROLLS = ['flick', 'read', 'skim', 'mixed', 'steady', 'jumpy']

function timeOfDay(hour) {
  if (hour < 6) return { name: '새벽', pace: 1.15, idle: 0.08 }
  if (hour < 9) return { name: '출근길', pace: 0.9, idle: 0 }
  if (hour < 12) return { name: '오전', pace: 1, idle: 0 }
  if (hour < 14) return { name: '점심', pace: 1.05, idle: 0.05 }
  if (hour < 18) return { name: '오후', pace: 1, idle: 0.03 }
  if (hour < 22) return { name: '저녁', pace: 1.08, idle: 0.06 }
  return { name: '밤', pace: 1.15, idle: 0.1 }
}

export function rollPersona(rng, now = new Date()) {
  const span = ([a, b]) => a + rng() * (b - a)
  const pick = (list) => list[Math.floor(rng() * list.length)]
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))

  const s = pick(SITUATIONS)
  const side = rng() < 0.35 ? pick(SITUATIONS) : s
  const mix = side === s ? 0 : span([0.15, 0.4])
  const blend = (key) => span(s[key]) * (1 - mix) + span(side[key]) * mix
  const person = pick(PEOPLE)
  const typist = pick(TYPISTS)
  const mood = pick(MOODS)
  const style = pick(STYLES)
  const time = timeOfDay(now.getHours())

  const paceMul = clamp(blend('pace') * mood.pace * person.pace * time.pace * span([0.9, 1.1]), 0.5, 1.8)
  const pace = paceMul < 0.85 ? 'fast' : paceMul > 1.2 ? 'slow' : 'normal'
  const ms = (n) => Math.max(1, Math.round(n * paceMul))
  const range = (a, b) => {
    const lo = ms(a * span([0.7, 1.3]))
    return [lo, Math.max(lo + 1, ms(b * span([0.75, 1.3])))]
  }

  const keyBase = clamp(span(typist.delay) * person.type * (0.85 + paceMul * 0.15), 50, 380)
  const typeDelayMin = Math.round(keyBase * span([0.55, 0.8]))
  const typeDelayMax = Math.round(keyBase * span([1.3, 1.9]))
  const [thinkMin, thinkMax] = range(700, 3200)
  const [wordPauseMin, wordPauseMax] = range(160, 650)
  const scrollStyle = style.name === '훑어보기형' && rng() < 0.6 ? pick(['skim', 'jumpy'])
    : pace === 'fast' && rng() < 0.55 ? pick(['flick', 'skim', 'jumpy'])
      : s.stay[0] >= 0.45 && rng() < 0.55 ? pick(['read', 'steady']) : pick(SCROLLS)
  const hand = rng() < 0.12 ? 'left' : rng() < 0.2 ? 'both' : 'right'
  const burstsLo = pace === 'fast' ? 0 : Math.floor(rng() * 3)
  const opensLo = Math.max(0, s.opens[0] + style.opens)
  const opensHi = Math.max(opensLo + 1, s.opens[1] + style.opens)
  const fidget = span([0.4, 1.6]) * (0.6 + person.skill * 0.6)

  return {
    situation: s.name,
    person: person.name,
    typist: typist.name,
    mood: mood.name,
    style: style.name,
    time: time.name,
    hand,
    pace,
    paceMul,
    typoRate: clamp(span(typist.typo) * person.typo * (pace === 'fast' ? 1.2 : 1), 0.004, 0.2),
    thinkMin,
    thinkMax,
    scrollStyle,
    scrollGain: span([0.65, 1.45]),
    scrollUp: clamp(span([0.05, 0.3]) * (pace === 'fast' ? 0.6 : 1), 0.02, 0.35),
    thumbX: hand === 'left' ? span([0.25, 0.42]) : hand === 'both' ? span([0.42, 0.58]) : span([0.55, 0.75]),
    tapBias: span([0.3, 0.7]),
    idleRate: clamp((mood.idle + time.idle) * span([0.6, 1.4]), 0, 0.55),
    overshootSpread: Math.round(span([4, 18])),
    overshootRadius: Math.round(span([70, 170])),
    typeDelayMin,
    typeDelayMax,
    typeBurst: !!typist.burst || rng() < 0.15,
    wordPauseMin,
    wordPauseMax,
    pauseRate: span([0.02, 0.12]),
    rereadRate: pace === 'fast' ? span([0, 0.2]) : span([0.2, 0.65]),
    clickHesitate: range(style.name === '망설임형' ? 150 : 60, style.name === '망설임형' ? 800 : 420),
    arriveBursts: [burstsLo, burstsLo + 1 + Math.floor(rng() * 3)],
    searchBursts: pace === 'fast' ? [1, 3] : [2, 3 + Math.floor(rng() * 4)],
    stayBias: clamp(blend('stay'), 0, 1),
    staySpread: span([0.12, 0.4]),
    wanderMul: clamp(blend('wander'), 0.25, 1),
    opens: [opensLo, opensHi],
    tabs: [...new Set([...s.tabs, ...side.tabs])],
    tabCount: s.tabCount,
    revisitRate: style.name === '망설임형' ? span([0.25, 0.5]) : span([0, 0.2]),
    words: s.words,
    placeRate: clamp(s.place * (1 - mix) + side.place * mix + span([-0.15, 0.15]), 0.05, 0.95),
    communityRate: clamp(s.community * (1 - mix) + side.community * mix + span([-0.15, 0.15]), 0.05, 0.95),
    backRate: clamp(s.back + style.back + span([-0.15, 0.15]), 0.05, 0.9),
    forwardRate: span([0.1, 0.45]),
    researchRate: clamp(style.research * span([0.6, 1.4]), 0, 0.5),
    reloadRate: clamp(span([0.03, 0.14]) * fidget * (mood.name === '짜증' ? 1.8 : 1), 0, 0.3),
    historyRate: clamp(span([0.04, 0.16]) * fidget * (style.name === '망설임형' ? 1.6 : 1), 0, 0.3),
    googleRate: rng() < 0.3 ? span([0, 0.15]) : rng() < 0.2 ? span([0.6, 0.9]) : span([0.15, 0.55]),
  }
}

/** 설정한 체류 범위 안에서 이 사람의 구간을 고른다. */
export function personaStay(persona, lo, hi) {
  const width = Math.max(0, hi - lo)
  const center = lo + width * persona.stayBias
  const half = width * persona.staySpread
  const a = Math.max(lo, Math.round(center - half))
  const b = Math.min(hi, Math.max(a + 1, Math.round(center + half)))
  return [Math.min(a, b), b]
}

export function personaKeyword(rng, persona, list) {
  const fit = list.filter((w) => persona.words.test(w))
  const pool = fit.length && rng() < 0.8 ? fit : list
  return pool[Math.floor(rng() * pool.length)]
}

const PACE_NAMES = { fast: '빠름', normal: '보통', slow: '느림' }
const SCROLL_NAMES = { flick: '휙휙', read: '정독', skim: '훑기', mixed: '혼합', steady: '일정', jumpy: '들쭉날쭉' }

export function describePersona(p) {
  return [
    p.situation, p.person, p.mood, p.style, p.typist, p.time,
    `속도 ${PACE_NAMES[p.pace] || p.pace}`,
    `스크롤 ${SCROLL_NAMES[p.scrollStyle] || p.scrollStyle}`,
  ].join(', ')
}
