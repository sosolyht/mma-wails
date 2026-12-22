import {useEffect, useState} from 'react';
import {FetchProxies, ProxyReady, SetProxyKey} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';

// 프록시 공급사에서 한국 프록시를 받아 목록 끝에 붙인다.
// blocked: 저장하지 않은 목록이 있으면 받지 않는다 (받은 뒤 목록을 다시 읽기 때문)
export default function ProxyFetch({blocked, onFetched}: {blocked: boolean, onFetched: (note: string) => void}) {
    const [ready, setReady] = useState<boolean>();
    const [key, setKey] = useState('');
    const [count, setCount] = useState(10);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        ProxyReady().then(setReady).catch(() => setReady(false));
    }, []);

    const saveKey = async () => {
        setError('');
        try {
            await SetProxyKey(key.trim());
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
            const r = await FetchProxies(main.ProxyRequest.createFrom({count}));
            onFetched(`프록시를 받아 왔습니다 · 전체 ${r.count}개`);
        } catch (e) {
            setError(`받아오기 실패: ${e}`);
        }
        setBusy(false);
    };

    if (ready === undefined) return null;

    if (!ready) {
        return (
            <div className="fetch">
                <span className="fetch-title">프록시 받아오기</span>
                <input type="password" autoComplete="off" aria-label="프록시 API 키" value={key}
                       onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && key.trim() && saveKey()}/>
                <button className="act" disabled={!key.trim()} onClick={saveKey}>키 저장</button>
                <span className="hint">API 키를 넣으면 한국 프록시를 받아 올 수 있습니다. 키는 이 PC의 AppData에만 저장됩니다.</span>
                {error && <p className="error" role="alert">{error}</p>}
            </div>
        );
    }

    return (
        <div className="fetch">
            <span className="fetch-title">프록시 받아오기</span>
            <label>개수 <input type="number" min={1} max={1000} value={count}
                              onChange={(e) => setCount(Math.min(1000, Math.max(1, Number(e.target.value) || 1)))}/></label>
            <button className="primary" disabled={busy || blocked} onClick={fetchProxies}
                    title={blocked ? '목록을 먼저 저장해 주세요' : undefined}>
                {busy ? '받는 중' : '받아오기'}
            </button>
            <span className="hint">한국 IP · 60분 유지 (사이클 후 자동 재발급) · 이 PC의 IP가 스마트프록시 허용 목록에 있어야 합니다.</span>
            {error && <p className="error" role="alert">{error}</p>}
        </div>
    );
}
