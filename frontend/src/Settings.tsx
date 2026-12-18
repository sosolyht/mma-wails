import {useEffect, useState} from 'react';
import {ApiKeyMasked, GetAutostart, ProxyBandwidth, SetAutostart, WarmRandomKeywords} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';
import {capitalize, dateText} from './format';

export default function Settings({account, connection, headless, onMode}: {
    account?: main.Account, connection: {dot: string, text: string}, headless: boolean, onMode: (headless: boolean) => void,
}) {
    const [key, setKey] = useState('');
    const [keywords, setKeywords] = useState<string[]>([]);
    const [bw, setBw] = useState<main.ProxyBandwidth>();
    const [autostart, setAutostart] = useState(true);
    const [autostartError, setAutostartError] = useState('');

    useEffect(() => {
        ApiKeyMasked().then(setKey).catch(() => {});
        WarmRandomKeywords().then((list) => setKeywords(list ?? [])).catch(() => {});
        ProxyBandwidth().then(setBw).catch(() => {});
        GetAutostart().then(setAutostart).catch(() => {});
    }, []);

    const toggleAutostart = (on: boolean) => {
        setAutostartError('');
        SetAutostart(on).then(() => setAutostart(on)).catch((e) => setAutostartError(`${e}`));
    };

    return (
        <section className="sheet settings-sheet">
            <header><h1>설정</h1></header>

            <div className="setting">
                <div><h2>시작 방식</h2><p className="hint">다음에 시작하는 프로필부터 적용됩니다</p></div>
                <span className="segmented" role="group" aria-label="시작 방식">
                    <button aria-pressed={!headless} onClick={() => onMode(false)}>창 보기</button>
                    <button aria-pressed={headless} onClick={() => onMode(true)}>창 없이</button>
                </span>
            </div>

            <div className="setting">
                <div>
                    <h2>자동 실행</h2>
                    <p className="hint">{autostartError || '로그인하면 최소화된 채로 켜집니다'}</p>
                </div>
                <label className="state">
                    <input type="checkbox" checked={autostart} onChange={(e) => toggleAutostart(e.target.checked)}/>
                    Windows 시작 시 자동 실행 (최소화)
                </label>
            </div>

            <div className="setting">
                <div><h2>Browser</h2><p className="hint">API 키 {key || '없음'}</p></div>
                <span className="state"><span className={`dot ${connection.dot}`}/>{connection.text}</span>
            </div>
            <dl className="facts">
                <div><dt>요금제</dt><dd>{account?.plan ? capitalize(account.plan) : '-'}</dd></div>
                <div><dt>동시 실행</dt><dd>{account ? `${account.concurrency}개` : '-'}</dd></div>
                <div><dt>만료일</dt><dd>{account?.expiresAt ? dateText(account.expiresAt) : '-'}</dd></div>
            </dl>

            <div className="setting">
                <div>
                    <h2>프록시 잔여</h2>
                    <p className="hint">주거용 프록시 남은 용량</p>
                </div>
                <span className="state mono">
                    {bw?.ok ? `${bw.leftGb.toFixed(2)} GB` : (bw?.error ? '확인 실패' : '…')}
                </span>
            </div>

            <div className="setting column">
                <div>
                    <h2>랜덤 키워드</h2>
                    <p className="hint">
                        봇 둘러보기 검색에 씁니다 · 지금은 하드코딩 {keywords.length}개 (임시)
                    </p>
                </div>
                <textarea className="warm-keywords" readOnly rows={12}
                          value={keywords.join('\n')}
                          aria-label="랜덤 키워드 목록"/>
            </div>
        </section>
    );
}
