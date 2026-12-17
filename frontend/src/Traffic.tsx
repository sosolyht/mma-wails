import {useEffect, useMemo, useState} from 'react';
import {ClearTrafficLogs, TrafficLogs} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';
import ConfirmModal from './ConfirmModal';

function mb(n: number) {
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function typeLine(by?: {[k: string]: number}) {
    if (!by) return '';
    return Object.entries(by)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([k, v]) => `${k} ${mb(v)}`)
        .join(' · ');
}

export default function Traffic() {
    const [rows, setRows] = useState<main.TrafficLog[] | null>(null);
    const [open, setOpen] = useState<string>('');
    const [error, setError] = useState('');
    const [askClear, setAskClear] = useState(false);
    const [clearing, setClearing] = useState(false);

    const load = () => {
        setError('');
        TrafficLogs().then((list) => setRows(list ?? [])).catch((e) => {
            setRows([]);
            setError(String(e?.message || e || '불러오기 실패'));
        });
    };

    const clear = async () => {
        if (clearing) return;
        setClearing(true);
        try {
            await ClearTrafficLogs();
            setAskClear(false);
            setOpen('');
            load();
        } catch (e) {
            setError(String((e as Error)?.message || e || '초기화 실패'));
        } finally {
            setClearing(false);
        }
    };

    useEffect(() => { load(); }, []);

    const summary = useMemo(() => {
        const list = rows ?? [];
        const withBytes = list.filter((r) => (r.proxyBytes || 0) > 0 || (r.cacheBytes || 0) > 0 || (r.directBytes || 0) > 0);
        const proxy = withBytes.reduce((s, r) => s + (r.proxyBytes || 0), 0);
        const direct = withBytes.reduce((s, r) => s + (r.directBytes || 0), 0);
        const cache = withBytes.reduce((s, r) => s + (r.cacheBytes || 0), 0);
        const avgProxy = withBytes.length ? proxy / withBytes.length : 0;
        return {count: list.length, measured: withBytes.length, proxy, direct, cache, avgProxy};
    }, [rows]);

    return (
        <section className="sheet settings-sheet traffic-sheet">
            <header>
                <h1>사용량</h1>
                <span className="traffic-actions">
                    <button type="button" className="act" onClick={load}>새로고침</button>
                    <button type="button" className="act danger" disabled={clearing} onClick={() => setAskClear(true)}>
                        {clearing ? '지우는 중…' : '기록 초기화'}
                    </button>
                </span>
            </header>
            <p className="hint">
                proxy = 프록시로 나간 양. direct = 공용 CDN PC 직행(GB 안 탐). cache = 로컬 hit.
                상세 URL은 proxy만. CDN 캐시 `%AppData%\mma\asset-cache` · 24h TTL.
            </p>
            {error && <p className="error">{error}</p>}

            <dl className="facts">
                <div><dt>기록</dt><dd>{summary.count}개</dd></div>
                <div><dt>측정</dt><dd>{summary.measured}개</dd></div>
                <div><dt>proxy</dt><dd className="mono">{mb(summary.proxy)}</dd></div>
                <div><dt>direct</dt><dd className="mono">{mb(summary.direct)}</dd></div>
                <div><dt>cache</dt><dd className="mono">{mb(summary.cache)}</dd></div>
            </dl>
            <p className="hint">세션당 proxy 평균 {summary.measured ? mb(summary.avgProxy) : '-'}</p>

            <ul className="traffic-list">
                {(rows ?? []).map((r) => {
                    const id = r.file;
                    const expanded = open === id;
                    return (
                        <li key={id} className={expanded ? 'open' : undefined}>
                            <button type="button" className="traffic-row" onClick={() => setOpen(expanded ? '' : id)}>
                                <span className="traffic-main">
                                    <b>{r.profile || '(이름 없음)'}</b>
                                    <span className="dim">
                                        {r.region || '-'} · {r.lastResult || '-'} · {r.seconds}s
                                        {(r.cacheHits || 0) > 0 ? ` · cache ${r.cacheHits}hit` : ''}
                                    </span>
                                </span>
                                <span className="mono traffic-bytes">
                                    <span>{mb(r.proxyBytes || 0)}</span>
                                    {(r.directBytes || 0) > 0 && <span className="dim">+{mb(r.directBytes)}d</span>}
                                    {(r.cacheBytes || 0) > 0 && <span className="dim">+{mb(r.cacheBytes)}c</span>}
                                </span>
                            </button>
                            {expanded && (
                                <div className="traffic-detail">
                                    <p className="hint">{typeLine(r.byType) || '유형별 데이터 없음'}</p>
                                    <ol>
                                        {(r.top ?? []).slice(0, 12).map((t) => (
                                            <li key={t.url + String(t.bytes) + t.type}>
                                                <span className="mono">{mb(t.bytes)}</span>
                                                <span className="dim">{t.type}</span>
                                                <code title={t.url}>{t.url}</code>
                                            </li>
                                        ))}
                                        {!(r.top ?? []).length && <li className="dim">URL 상세 없음</li>}
                                    </ol>
                                </div>
                            )}
                        </li>
                    );
                })}
                {rows?.length === 0 && <li className="dim">아직 기록이 없습니다. 봇을 한 번 돌려 보세요.</li>}
            </ul>

            <ConfirmModal open={askClear} title="사용량 기록 초기화"
                          message="사용량 기록(warm-logs)을 모두 지울까요? 정적 캐시 파일은 그대로 둡니다."
                          confirmLabel="지우기" danger busy={clearing}
                          onConfirm={clear}
                          onCancel={() => { if (!clearing) setAskClear(false); }}/>
        </section>
    );
}
