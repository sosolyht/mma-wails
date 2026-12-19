import {useEffect, useState} from 'react';
import {
    ApiKeyMasked, GetAutostart, Version, LightningKeyMasked, ProxyBandwidth, SaveRandomKeywords, SetApiKey, SetAutostart,
    SetLightningKey, WarmRandomKeywords,
} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';
import {capitalize, dateText} from './format';

// 서버에 저장되는 키 입력칸: 저장하면 모든 PC가 곧 새 값을 받는다
function KeyRow({title, masked, onSave}: {title: string, masked: string, onSave: (key: string) => Promise<void>}) {
    const [value, setValue] = useState('');
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState('');
    const save = async () => {
        setBusy(true);
        setNote('');
        try {
            await onSave(value.trim());
            setValue('');
            setNote('저장했습니다 · 모든 PC에 적용됩니다');
        } catch (e) {
            setNote(`${e}`);
        }
        setBusy(false);
    };
    return (
        <div className="setting keyset">
            <div className="keyset-text">
                <h2>{title}</h2>
                <p className="hint">{note || `${masked || '없음'} · 서버에 저장`}</p>
            </div>
            <div className="key-row">
                <input type="password" autoComplete="off" aria-label={`${title} 새 값`} placeholder="새 키 붙여넣기"
                       value={value} onChange={(e) => setValue(e.target.value)}
                       onKeyDown={(e) => e.key === 'Enter' && value.trim() && !busy && save()}/>
                <button className="act" disabled={!value.trim() || busy} onClick={save}>{busy ? '저장 중…' : '저장'}</button>
            </div>
        </div>
    );
}

export default function Settings({account, connection, headless, onMode}: {
    account?: main.Account, connection: {dot: string, text: string}, headless: boolean, onMode: (headless: boolean) => void,
}) {
    const [key, setKey] = useState('');
    const [proxyKey, setProxyKey] = useState('');
    const [keywords, setKeywords] = useState<string[]>([]);
    const [kwText, setKwText] = useState('');
    const [kwNote, setKwNote] = useState('');
    const [kwBusy, setKwBusy] = useState(false);
    const [bw, setBw] = useState<main.ProxyBandwidth>();
    const [autostart, setAutostart] = useState(true);
    const [autostartError, setAutostartError] = useState('');

    useEffect(() => {
        ApiKeyMasked().then(setKey).catch(() => {});
        LightningKeyMasked().then(setProxyKey).catch(() => {});
        WarmRandomKeywords().then((list) => { setKeywords(list ?? []); setKwText((list ?? []).join('\n')); }).catch(() => {});
        ProxyBandwidth().then(setBw).catch(() => {});
        GetAutostart().then(setAutostart).catch(() => {});
    }, []);

    const [appVersion, setAppVersion] = useState('');
    useEffect(() => {
        Version().then(setAppVersion).catch(() => {});
    }, []);

    const saveKeywords = async () => {
        setKwBusy(true);
        setKwNote('');
        try {
            const list = kwText.split('\n').map((w) => w.trim()).filter(Boolean);
            await SaveRandomKeywords(list);
            const fresh = await WarmRandomKeywords();
            setKeywords(fresh ?? []);
            setKwText((fresh ?? []).join('\n'));
            setKwNote('저장했습니다 · 모든 PC에 적용됩니다');
        } catch (e) {
            setKwNote(`${e}`);
        }
        setKwBusy(false);
    };
    const kwDirty = kwText.split('\n').map((w) => w.trim()).filter(Boolean).join('\n') !== keywords.join('\n');

    const toggleAutostart = (on: boolean) => {
        setAutostartError('');
        SetAutostart(on).then(() => setAutostart(on)).catch((e) => setAutostartError(`${e}`));
    };

    return (
        <section className="sheet settings-sheet">
            <header><h1>설정</h1></header>

            <div className="setting">
                <div><h2>버전</h2><p className="hint">병무청 앱 버전</p></div>
                <span className="state">{appVersion || '확인 중'}</span>
            </div>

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
                <div><h2>Browser</h2><p className="hint">Antibrow 계정</p></div>
                <span className="state"><span className={`dot ${connection.dot}`}/>{connection.text}</span>
            </div>
            <dl className="facts">
                <div><dt>요금제</dt><dd>{account?.plan ? capitalize(account.plan) : '-'}</dd></div>
                <div><dt>동시 실행</dt><dd>{account ? `${account.concurrency}개` : '-'}</dd></div>
                <div><dt>만료일</dt><dd>{account?.expiresAt ? dateText(account.expiresAt) : '-'}</dd></div>
            </dl>

            <KeyRow title="안티브라우저 API 키" masked={key} onSave={async (k) => {
                try { await SetApiKey(k); } finally { ApiKeyMasked().then(setKey).catch(() => {}); }
            }}/>
            <KeyRow title="프록시 API 키" masked={proxyKey} onSave={async (k) => {
                try { await SetLightningKey(k); } finally { LightningKeyMasked().then(setProxyKey).catch(() => {}); }
            }}/>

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
                        {kwNote || `봇 둘러보기 검색에 씁니다 · ${keywords.length}개 · 한 줄에 하나 · 서버에 저장됩니다`}
                    </p>
                </div>
                <textarea className="warm-keywords editable" rows={12}
                          value={kwText} onChange={(e) => setKwText(e.target.value)}
                          aria-label="랜덤 키워드 목록"/>
                <div className="key-row end">
                    <button className="act" disabled={!kwDirty || kwBusy} onClick={saveKeywords}>
                        {kwBusy ? '저장 중…' : '키워드 저장'}
                    </button>
                </div>
            </div>
        </section>
    );
}
