import {useEffect, useRef, useState} from 'react';
import {ClaimProxy, ManagedProxies as Load, ReleaseProxy, SwapProxy} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';
import {managedName} from './managed';

// Antibrow's own proxies: held by the account, up to a number at once, and a
// number of exits a month. 교체 and 반납 cannot be undone, so they ask once more.
export default function ManagedProxies({onChanged}: {onChanged: () => void}) {
    const [data, setData] = useState<main.ManagedProxies>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [sure, setSure] = useState('');
    const timer = useRef<number>(undefined);
    useEffect(() => () => window.clearTimeout(timer.current), []);

    const load = async () => setData(await Load());
    useEffect(() => {
        load().catch((e) => setError(String(e)));
    }, []);

    const run = async (action: () => Promise<void>) => {
        setSure('');
        setError('');
        setBusy(true);
        try {
            await action();
            onChanged();
            await load();
        } catch (e) {
            setError(String(e));
        }
        setBusy(false);
    };

    const ask = (what: string, action: () => Promise<void>) => {
        window.clearTimeout(timer.current);
        if (sure === what) {
            run(action);
            return;
        }
        setSure(what);
        timer.current = window.setTimeout(() => setSure(''), 4000);
    };

    const q = data?.quota;
    const full = !!q && q.holdCap > 0 && q.held >= q.holdCap;

    return (
        <>
            {q && (
                <dl className="facts">
                    <div><dt>가진 프록시</dt><dd>{q.held} / {q.holdCap}</dd></div>
                    <div><dt>이번 달 사용</dt><dd>{q.used} / {q.limit}</dd></div>
                    <div><dt>이번 달 남음</dt><dd>{q.remaining}</dd></div>
                </dl>
            )}
            {!data && !error && <p className="hint">불러오는 중…</p>}
            {data && !data.proxies?.length && (
                <p className="hint">아직 받은 프록시가 없습니다. 받은 뒤 프로필의 프록시 칸에서 고르면 됩니다.</p>
            )}
            {!!data?.proxies?.length && (
                <ul className="plain">
                    {data.proxies.map((p) => {
                        const used = p.usedBy ?? [];
                        return (
                            <li key={p.id}>
                                <span className="who">
                                    <span className="label">{managedName(p.id)}</span>
                                    <span className="meta">{used.length ? used.join(', ') : '쓰는 프로필 없음'}</span>
                                </span>
                                <button className={sure === `s${p.id}` ? 'act start' : 'act'} disabled={busy}
                                        title="다른 출구 IP로 바꿉니다. 쓰던 프로필도 새 프록시로 옮겨집니다"
                                        onClick={() => ask(`s${p.id}`, () => SwapProxy(p.id))}>
                                    {sure === `s${p.id}` ? 'IP 교체 확인' : 'IP 교체'}
                                </button>
                                <button className={sure === `r${p.id}` ? 'act warn' : 'act'} disabled={busy || used.length > 0}
                                        title={used.length ? '쓰는 프로필을 먼저 다른 프록시로 바꿔 주세요' : '계정에서 이 프록시를 내놓습니다'}
                                        onClick={() => ask(`r${p.id}`, () => ReleaseProxy(p.id))}>
                                    {sure === `r${p.id}` ? '반납 확인' : '반납'}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
            {error && <p className="error" role="alert">{error}</p>}
            <footer>
                <span className="note">{full ? '가질 수 있는 수를 다 채웠습니다' : ''}</span>
                <button className="act start" disabled={busy || !data || full} onClick={() => run(ClaimProxy)}
                        title="이번 달 사용량에서 하나가 줄어들 수 있습니다">
                    {busy ? '처리 중' : '프록시 하나 받기'}
                </button>
            </footer>
        </>
    );
}
