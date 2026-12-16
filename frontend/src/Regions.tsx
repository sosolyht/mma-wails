import {useEffect, useState} from 'react';
import {
    DeleteRegion, Regions as ListRegions, SaveRegion, StartWarmup, StopWarmup, WarmConcurrency, SetWarmConcurrency,
} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import {main} from '../wailsjs/go/models';
import './Regions.css';

type WarmSettings = {
    minutesMin: number, minutesMax: number, wanderRatio: number,
    stayMin: number, stayMax: number, images: boolean,
};
type RegionDraft = {
    id: string, name: string, keywords: string[], targetGdids: string[],
    warm: WarmSettings, updatedAt: string,
};
type ProfileLite = {uuid?: string, name?: string, group?: string};

type WarmProgress = {
    index: number, total: number, profile: string, region?: string, phase: string,
    seconds: number, visits: number, message: string,
};

type JobRow = {profile: string, region: string, phase: string, message?: string};

const emptyWarm = (): WarmSettings => ({
    minutesMin: 4, minutesMax: 9, wanderRatio: 0.65, stayMin: 12, stayMax: 55, images: true,
});

const blank = (): RegionDraft => ({
    id: '', name: '', keywords: [], targetGdids: [], warm: emptyWarm(), updatedAt: '',
});

export default function Regions({profiles}: {profiles: ProfileLite[]}) {
    const [regions, setRegions] = useState<RegionDraft[]>([]);
    const [sel, setSel] = useState('');
    const [draft, setDraft] = useState<RegionDraft>(blank());
    const [kwText, setKwText] = useState('');
    const [gdidText, setGdidText] = useState('');
    const [error, setError] = useState('');
    const [sheet, setSheet] = useState(false);
    const [scope, setScope] = useState<'all' | 'one'>('all');
    const [busy, setBusy] = useState(false);
    const [stopping, setStopping] = useState(false);
    const [jobs, setJobs] = useState<JobRow[]>([]);
    const [jobMeta, setJobMeta] = useState({done: 0, total: 0, fail: 0, label: '', status: ''});
    const [concurrency, setConcurrency] = useState(2);

    const asDraft = (r: main.Region | RegionDraft): RegionDraft => ({
        id: r.id || '',
        name: r.name || '',
        keywords: r.keywords || [],
        warm: {...emptyWarm(), ...(r.warm || {})},
        targetGdids: r.targetGdids || [],
        updatedAt: r.updatedAt || '',
    });

    const open = (r: RegionDraft) => {
        setSel(r.id);
        setDraft(asDraft(r));
        setKwText((r.keywords || []).join('\n'));
        setGdidText((r.targetGdids || []).join('\n'));
        setError('');
    };

    const reload = () => ListRegions().then((list) => {
        const next = (list ?? []).map(asDraft);
        setRegions(next);
        if (!sel && next[0]) open(next[0]);
        else if (sel) {
            const r = next.find((x) => x.id === sel);
            if (r) open(r);
        }
    }).catch((e) => setError(String(e)));

    useEffect(() => {
        reload();
        WarmConcurrency().then(setConcurrency).catch(() => {});
        return EventsOn('warm:progress', (p: WarmProgress) => {
            if (p.phase === 'stopping') {
                setStopping(true);
                setJobMeta((m) => ({...m, status: p.message || '중지 중'}));
                setJobs((prev) => prev.map((j) =>
                    j.phase === 'running' || j.phase === 'wander' || j.phase === 'hunt' || j.phase === 'proxy'
                        ? {...j, phase: 'stopping'}
                        : j.phase === 'queued' ? {...j, phase: 'cancelled'} : j,
                ));
                return;
            }
            if (p.phase === 'proxy' && !p.profile) {
                setBusy(true);
                setJobMeta((m) => ({
                    ...m,
                    total: p.total || m.total,
                    status: p.message || '프록시 갈아엎는중',
                }));
                return;
            }
            if ((p.phase === 'done' || p.phase === 'stopped' || p.phase === 'failed') && !p.profile) {
                setBusy(false);
                setStopping(false);
                setJobMeta((m) => ({
                    ...m,
                    total: p.total || m.total,
                    status: p.message || (p.phase === 'failed' ? '실패' : ''),
                }));
                return;
            }
            if (!p.profile) return;
            if (p.phase === 'proxy') {
                setJobMeta((m) => ({
                    ...m,
                    total: p.total || m.total,
                    status: p.message || '프록시 갈아엎는중',
                }));
            } else if (p.phase === 'running') {
                setJobMeta((m) => ({...m, status: ''}));
            }
            setJobs((prev) => {
                const i = prev.findIndex((j) => j.profile === p.profile);
                const row: JobRow = {
                    profile: p.profile,
                    region: p.region || (i >= 0 ? prev[i].region : ''),
                    phase: p.phase,
                    message: p.message,
                };
                if (i < 0) return [...prev, row];
                const next = [...prev];
                next[i] = {...next[i], ...row};
                return next;
            });
            if (p.total) setJobMeta((m) => ({...m, total: p.total}));
        });
    }, []);

    const countIn = (name: string) => profiles.filter((p) => p.group === name).length;
    const countAll = () => regions.reduce((n, r) => n + countIn(r.name), 0);

    const save = async () => {
        setError('');
        try {
            const saved = await SaveRegion(main.Region.createFrom({
                ...draft,
                keywords: kwText.split('\n'),
                targetGdids: gdidText.split('\n'),
            }));
            setSel(saved.id);
            await reload();
        } catch (e) {
            setError(String(e));
        }
    };

    const remove = async () => {
        if (!draft.id) return;
        if (!confirm(`「${draft.name || '이 지역'}」을 삭제할까요?`)) return;
        setError('');
        try {
            await DeleteRegion(draft.id);
            setSel('');
            setDraft(blank());
            setKwText('');
            setGdidText('');
            await reload();
        } catch (e) {
            setError(String(e));
        }
    };

    const openSheet = (next: 'all' | 'one') => {
        setScope(next);
        setError('');
        setStopping(false);
        const label = next === 'all' ? '전체실행' : draft.name;
        const roster = next === 'all'
            ? profiles.filter((p) => regions.some((r) => r.name === p.group))
            : profiles.filter((p) => p.group === draft.name);
        setJobs(roster.map((p) => ({
            profile: p.name || p.uuid || '',
            region: p.group || '',
            phase: 'queued',
        })));
        setJobMeta({done: 0, total: roster.length, fail: 0, label, status: ''});
        setSheet(true);
    };

    const start = async () => {
        setBusy(true);
        setStopping(false);
        setError('');
        setJobs((prev) => prev.map((j) => ({...j, phase: 'queued', message: undefined})));
        setJobMeta((m) => ({...m, done: 0, fail: 0, status: '프록시 갈아엎는중'}));
        try {
            await StartWarmup(scope === 'all' ? '*' : draft.id, []);
        } catch (e) {
            setError(String(e));
            setBusy(false);
            setJobMeta((m) => ({...m, status: ''}));
        }
    };

    const stop = () => {
        setStopping(true);
        StopWarmup();
    };

    const w = draft.warm || emptyWarm();
    const doneN = jobs.filter((j) => ['done', 'failed', 'stopped', 'cancelled'].includes(j.phase)).length;
    const failN = jobs.filter((j) => j.phase === 'failed').length;
    const pct = jobMeta.total ? Math.round((doneN / jobMeta.total) * 100) : 0;
    const phaseLabel = (ph: string, msg?: string) => {
        if (ph === 'proxy') return msg || '프록시 갈아엎는중';
        if (ph === 'queued' && msg) return msg;
        return ({
            queued: '대기', running: '실행', wander: '둘러보기', hunt: '목표',
            done: '성공', failed: '실패', stopped: '중지', stopping: '중지 중', cancelled: '취소',
        } as Record<string, string>)[ph] || ph;
    };

    return (
        <div className="regions">
            <aside className="regions-list">
                <header>
                    <h1>지역</h1>
                    <button type="button" className="act" onClick={() => {
                        setSel('');
                        setDraft(blank());
                        setKwText('');
                        setGdidText('');
                    }}>+ 지역</button>
                </header>
                <button type="button" className="act start regions-all" disabled={busy || countAll() === 0}
                        onClick={() => openSheet('all')}>
                    전체실행
                </button>
                <ul>
                    {regions.map((r) => (
                        <li key={r.id}>
                            <button type="button" className={sel === r.id ? 'on' : ''} onClick={() => open(r)}>
                                <strong>{r.name}</strong>
                                <span className="hint">{countIn(r.name)}개</span>
                            </button>
                        </li>
                    ))}
                </ul>
            </aside>
            <section className="regions-edit">
                <header>
                    <h1>{draft.id ? draft.name || '지역' : '새 지역'}</h1>
                    <button type="button" className="act" onClick={save}>저장</button>
                    {draft.id && <button type="button" className="act danger" onClick={remove}>삭제</button>}
                </header>

                <label>이름
                    <input value={draft.name} onChange={(e) => setDraft({...draft, name: e.target.value})}/>
                </label>
                <label>키워드 <span className="hint">한 줄에 하나 · 목표 gdid 찾을 때(후반). 둘러보기는 설정 랜덤 키워드</span>
                    <textarea rows={8} value={kwText} onChange={(e) => setKwText(e.target.value)}/>
                </label>
                <label>목표 gdid <span className="hint">한 줄에 하나 · 세션 후반에 찾음</span>
                    <textarea rows={4} value={gdidText} onChange={(e) => setGdidText(e.target.value)}/>
                </label>

                <div className="regions-row">
                    <label>최소 분
                        <input type="number" value={w.minutesMin}
                               onChange={(e) => setDraft({...draft, warm: {...w, minutesMin: Number(e.target.value)}})}/>
                    </label>
                    <label>최대 분
                        <input type="number" value={w.minutesMax}
                               onChange={(e) => setDraft({...draft, warm: {...w, minutesMax: Number(e.target.value)}})}/>
                    </label>
                    <label>머무는 초(최소)
                        <input type="number" value={w.stayMin}
                               onChange={(e) => setDraft({...draft, warm: {...w, stayMin: Number(e.target.value)}})}/>
                    </label>
                    <label>머무는 초(최대)
                        <input type="number" value={w.stayMax}
                               onChange={(e) => setDraft({...draft, warm: {...w, stayMax: Number(e.target.value)}})}/>
                    </label>
                </div>

                {draft.id && (
                    <div className="regions-cta">
                        <div>
                            <strong>이 지역만</strong>
                            <p className="hint">{countIn(draft.name)}개 · 끝나면 쿠키·저장소 삭제 후 지문 재생성</p>
                        </div>
                        <button type="button" className="act start" disabled={busy || !countIn(draft.name)}
                                onClick={() => openSheet('one')}>
                            쿠키 쌓기
                        </button>
                    </div>
                )}

                {error && <p className="error" role="alert">{error}</p>}
                <p className="hint">프로필 폼의 지역을 이 이름과 같게 고르면 대상이 됩니다.</p>
            </section>

            {sheet && (
                <div className="warm-modal-back" role="presentation" onClick={() => { if (!busy) setSheet(false); }}>
                    <div className="warm-modal" role="dialog" aria-modal="true"
                         aria-label={jobMeta.label || '쿠키 쌓기'}
                         onClick={(e) => e.stopPropagation()}>
                        <div className="warm-sheet-head">
                            <h2>{jobMeta.label || (scope === 'all' ? '전체실행' : draft.name)}</h2>
                            <span className={'warm-badge' + (busy ? (stopping ? ' stop' : ' run') : '')}>
                                {busy
                                    ? (stopping ? '중지 중' : (jobMeta.status?.includes('프록시') ? '프록시' : '실행 중'))
                                    : '대기'}
                            </span>
                            <label className="warm-conc">동시 실행
                                <input type="number" min={1} max={10} value={concurrency} disabled={busy}
                                       onChange={async (e) => {
                                           const n = Number(e.target.value);
                                           setConcurrency(n);
                                           try {
                                               await SetWarmConcurrency(n);
                                           } catch (err) {
                                               setError(String(err));
                                           }
                                       }}/>
                            </label>
                            {!busy && <button type="button" className="act start" disabled={!jobMeta.total} onClick={start}>시작</button>}
                            {busy && <button type="button" className="act danger" disabled={stopping} onClick={stop}>중지</button>}
                            <button type="button" className="act" disabled={busy} onClick={() => setSheet(false)}>닫기</button>
                        </div>
                        <div className="warm-bar" aria-hidden="true"><i style={{width: pct + '%'}}/></div>
                        <p className="hint warm-meta">
                            {jobMeta.status
                                ? <>{jobMeta.status} · </>
                                : null}
                            {doneN}/{jobMeta.total}
                            {failN > 0 && ` · 실패 ${failN}`}
                            {' · '}끝나면 클린 + 지문 재생성
                        </p>
                        <ul className="warm-jobs">
                            {jobs.map((j) => (
                                <li key={j.profile}>
                                    {j.region && <span className="warm-rg">{j.region}</span>}
                                    <span className="warm-name">{j.profile}</span>
                                    <span className={'warm-st ' + j.phase}>{phaseLabel(j.phase, j.message)}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                </div>
            )}
        </div>
    );
}
