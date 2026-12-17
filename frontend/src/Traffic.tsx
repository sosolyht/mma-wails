import {useEffect, useMemo, useState} from 'react';
import {TrafficLogs} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';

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

    const load = () => {
        setError('');
        TrafficLogs().then((list) => setRows(list ?? [])).catch((e) => {
            setRows([]);
            setError(String(e?.message || e || '불러오기 실패'));
        });
    };

    useEffect(() => { load(); }, []);

    const summary = useMemo(() => {
        const list = rows ?? [];
        const withBytes = list.filter((r) => r.proxyBytes > 0);
        const total = withBytes.reduce((s, r) => s + r.proxyBytes, 0);
        const avg = withBytes.length ? total / withBytes.length : 0;
        return {count: list.length, measured: withBytes.length, total, avg};
    }, [rows]);

    return (
        <section className="sheet settings-sheet traffic-sheet">
            <header>
                <h1>사용량</h1>
                <button type="button" className="act" onClick={load}>새로고침</button>
            </header>
            <p className="hint">
                봇 세션이 프록시로 받은 트래픽(CDP). 이미지·CSS abort 분은 거의 안 잡힘.
                측정 전 로그는 0으로 보일 수 있음.
            </p>
            {error && <p className="error">{error}</p>}

            <dl className="facts">
                <div><dt>기록</dt><dd>{summary.count}개</dd></div>
                <div><dt>측정됨</dt><dd>{summary.measured}개</dd></div>
                <div><dt>합계</dt><dd className="mono">{mb(summary.total)}</dd></div>
                <div><dt>세션 평균</dt><dd className="mono">{summary.measured ? mb(summary.avg) : '-'}</dd></div>
            </dl>

            <ul className="traffic-list">
                {(rows ?? []).map((r) => {
                    const id = r.file;
                    const expanded = open === id;
                    return (
                        <li key={id} className={expanded ? 'open' : undefined}>
                            <button type="button" className="traffic-row" onClick={() => setOpen(expanded ? '' : id)}>
                                <span className="traffic-main">
                                    <b>{r.profile || '(이름 없음)'}</b>
                                    <span className="dim">{r.region || '-'} · {r.lastResult || '-'} · {r.seconds}s</span>
                                </span>
                                <span className="mono">{mb(r.proxyBytes || 0)}</span>
                            </button>
                            {expanded && (
                                <div className="traffic-detail">
                                    <p className="hint">{typeLine(r.byType) || '유형별 데이터 없음'}</p>
                                    <ol>
                                        {(r.top ?? []).slice(0, 12).map((t) => (
                                            <li key={t.url + t.bytes}>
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
        </section>
    );
}
