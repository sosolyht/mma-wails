const cdpByPage = new WeakMap()

const CHO = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ']
const JUNG = [...'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ']
const JONG = ['', ...'ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ']
const VOWEL_PARTS = {
  ㅘ: ['ㅗ', 'ㅘ'], ㅙ: ['ㅗ', 'ㅙ'], ㅚ: ['ㅗ', 'ㅚ'],
  ㅝ: ['ㅜ', 'ㅝ'], ㅞ: ['ㅜ', 'ㅞ'], ㅟ: ['ㅜ', 'ㅟ'], ㅢ: ['ㅡ', 'ㅢ'],
}
const JONG_PARTS = {
  ㄳ: ['ㄱ', 'ㄳ'], ㄵ: ['ㄴ', 'ㄵ'], ㄶ: ['ㄴ', 'ㄶ'],
  ㄺ: ['ㄹ', 'ㄺ'], ㄻ: ['ㄹ', 'ㄻ'], ㄼ: ['ㄹ', 'ㄼ'], ㄽ: ['ㄹ', 'ㄽ'],
  ㄾ: ['ㄹ', 'ㄾ'], ㄿ: ['ㄹ', 'ㄿ'], ㅀ: ['ㄹ', 'ㅀ'], ㅄ: ['ㅂ', 'ㅄ'],
}

function syll(cho, jung, jong = '') {
  return String.fromCharCode(0xac00 + (CHO.indexOf(cho) * 21 + JUNG.indexOf(jung)) * 28 + JONG.indexOf(jong))
}

export function hangulComposeSteps(ch) {
  if (/^[ㄱ-ㅎㅏ-ㅣ]$/.test(ch)) return [ch]
  const code = ch.charCodeAt(0) - 0xac00
  if (code < 0 || code > 11171) return null
  const cho = CHO[Math.floor(code / 588)]
  const jung = JUNG[Math.floor((code % 588) / 28)]
  const jong = JONG[code % 28]
  const steps = [cho]
  for (const vowel of VOWEL_PARTS[jung] || [jung]) steps.push(syll(cho, vowel))
  if (jong) {
    for (const part of JONG_PARTS[jong] || [jong]) steps.push(syll(cho, jung, part))
  }
  return steps
}

async function cdpOf(page) {
  let pending = cdpByPage.get(page)
  if (!pending) {
    pending = page.context().newCDPSession(page)
    cdpByPage.set(page, pending)
  }
  return pending
}

async function processKey(cdp, down) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: down ? 'rawKeyDown' : 'keyUp',
    windowsVirtualKeyCode: 229,
    nativeVirtualKeyCode: 229,
    key: 'Process',
    code: '',
  })
}

export async function typeHangul(page, ch, delayMs, sleep) {
  const steps = hangulComposeSteps(ch)
  if (!steps) return false
  const cdp = await cdpOf(page)
  for (const step of steps) {
    if (delayMs) await sleep(delayMs)
    await processKey(cdp, true)
    await cdp.send('Input.imeSetComposition', {
      text: step,
      selectionStart: step.length,
      selectionEnd: step.length,
    })
    await processKey(cdp, false)
  }
  await cdp.send('Input.insertText', { text: ch })
  return true
}
