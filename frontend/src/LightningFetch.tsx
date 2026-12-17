import {useEffect, useState} from 'react';
import {FetchLightningProxies, LightningReady, SetLightningKey} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';

// 워밍 후 재발급과 동일하게 sticky TTL 60분 고정
const TTL_MINUTES = 60;

// LightningProxies에서 한국 프록시를 받아 목록 끝에 붙인다.
// blocked: 저장하지 않은 목록이 있으면 받지 않는다 (받은 뒤 목록을 다시 읽기 때문)
export default function LightningFetch({blocked, onFetched}: {blocked: boolean, onFetched: (note: string) => void}) {
    const [ready, setReady] = useState<boolean>();
    const [key, setKey] = useState('');
    const [count, setCount] = useState(10);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        LightningReady().then(setReady).catch(() => setReady(false));
    }, []);

    const saveKey = async () => {
        setError('');
        try {
            await SetLightningKey(key.trim());
            setKey('');
            setReady(true);
        } catch (e) {
            setError(`키 저장 실패: ${e}`);
        }
    };

    const fetchProxies = async () => {
        setError('');
        setBusy(true);
        try {
            const r = await FetchLightningProxies(main.LightningRequest.createFrom({count, minutes: TTL_MINUTES}));
            onFetched(`${count}개를 받아 왔습니다 · 전체 ${r.count}개`);
        } catch (e) {
            setError(`받아오기 실패: ${e}`);
        }
        setBusy(false);
    };

    if (ready === undefined) return null;

    if (!ready) {
        return (
            <div className="fetch">
                <span className="fetch-title">LightningProxies</span>
                <input type="password" autoComplete="off" aria-label="LightningProxies API 키" value={key}
                       onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && key.trim() && saveKey()}/>
                <button className="act" disabled={!key.trim()} onClick={saveKey}>키 저장</button>
                <span className="hint">API 키를 넣으면 한국 프록시를 받아 올 수 있습니다. 키는 이 PC의 AppData에만 저장됩니다.</span>
                {error && <p className="error" role="alert">{error}</p>}
            </div>
        );
    }

    return (
        <div className="fetch">
            <span className="fetch-title">LightningProxies</span>
            <label>개수 <input type="number" min={1} max={1000} value={count}
                              onChange={(e) => setCount(Math.min(1000, Math.max(1, Number(e.target.value) || 1)))}/></label>
            <button className="primary" disabled={busy || blocked} onClick={fetchProxies}
                    title={blocked ? '목록을 먼저 저장해 주세요' : undefined}>
                {busy ? '받는 중' : '받아오기'}
            </button>
            <span className="hint">한국 IP로 받습니다. 줄마다 다른 IP · 60분 sticky (사이클 후 자동 재발급).</span>
            {error && <p className="error" role="alert">{error}</p>}
        </div>
    );
}
