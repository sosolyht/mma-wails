import {useEffect, useRef, useState} from 'react';
import {SetWarmConcurrency, StartWarmup, StopWarmup, WarmConcurrency} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import './WarmSheet.css';

type ProfileLite = {uuid?: string, name?: string, group?: string};
type RegionLite = {id: string, name: string};

type WarmProgress = {
    index: number, total: number, profile: string, region?: string, phase: string,
    seconds: number, visits: number, message: string,
};

type JobRow = {profile: string, region: string, phase: string, message?: string};

export type WarmTarget =
    | {kind: 'all'}
    | {kind: 'region', id: string, name: string}
    | {kind: 'profiles', names: string[]};

type Outcome = 'idle' | 'run' | 'done' | 'stopped' | 'failed';

const phaseLabel = (ph: string, msg?: string) => {
    if (ph === 'proxy') return msg || '프록시 갈아엎는중';
    if (ph === 'queued' && msg) return msg;
    return ({
        queued: '대기', running: '실행', wander: '둘러보기', hunt: '목표',
        done: '성공', failed: '실패', stopped: '중지', stopping: '중지 중', cancelled: '취소',
    } as Record<string, string>)[ph] || ph;
};

const targetKey = (t: WarmTarget | null) =>
    !t ? '' : t.kind === 'all' ? 'all' : t.kind === 'region' ? `region:${t.id}` : `profiles:${t.names.join(',')}`;

const terminal = (ph: string) => ['done', 'failed', 'stopped', 'cancelled'].includes(ph);

const rosterFor = (target: WarmTarget, profiles: ProfileLite[], regions: RegionLite[]) => {
    let list: ProfileLite[];
    if (target.kind === 'all') {
        list = profiles.filter((p) => regions.some((r) => r.name === p.group));
    } else if (target.kind === 'region') {
        list = profiles.filter((p) => p.group === target.name);
    } else {
        const want = new Set(target.names);
        list = profiles.filter((p) => want.has(p.name || '') || want.has(p.uuid || ''));
    }
    return list.map((p) => ({
        // Go warmTasks는 ActiveProfiles의 UUID(=Name)를 쓴다
        profile: p.name || p.uuid || '',
        region: p.group || '',
        phase: 'queued',
    }));
};

export default function WarmSheet({target, profiles, regions, onClose, onError, onBusy}: {
    target: WarmTarget | null,
    profiles: ProfileLite[],
    regions: RegionLite[],
    onClose: () => void,
    onError: (msg: string) => void,
    onBusy?: (busy: boolean) => void,
}) {
    const [busy, setBusy] = useState(false);
    const [stopping, setStopping] = useState(false);
    const [minimized, setMinimized] = useState(false);
    const [outcome, setOutcome] = useState<Outcome>('idle');
    const [jobs, setJobs] = useState<JobRow[]>([]);
    const [jobMeta, setJobMeta] = useState({total: 0, label: '', status: ''});
    const [concurrency, setConcurrency] = useState(2);
    const lastKey = useRef('');
    const started = useRef(false); // 시작 후엔 프로필 폴링으로 대기열을 다시 만들지 않음

    useEffect(() => {
        onBusy?.(busy);
    }, [busy, onBusy]);

    useEffect(() => {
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
                setOutcome('run');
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
                setOutcome(p.phase === 'done' ? 'done' : p.phase === 'failed' ? 'failed' : 'stopped');
                setJobMeta((m) => ({
                    ...m,
                    total: p.total || m.total,
                    status: p.message || (p.phase === 'failed' ? '실패' : p.phase === 'stopped' ? '중지됨' : '완료'),
                }));
                return;
            }
            if (!p.profile) return;
            if (p.phase === 'proxy') {
                setBusy(true);
                setOutcome('run');
                setJobMeta((m) => ({
                    ...m,
                    total: p.total || m.total,
                    status: p.message || '프록시 갈아엎는중',
                }));
            } else if (p.phase === 'running') {
                setBusy(true);
                setOutcome('run');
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

    // 대상이 바뀌면 세션 리셋. 시작 전에는 프로필 목록으로 대기열만 채움.
    useEffect(() => {
        if (!target) {
            lastKey.current = '';
            started.current = false;
            setMinimized(false);
            setBusy(false);
            setStopping(false);
            setOutcome('idle');
            setJobs([]);
            return;
        }
        const key = targetKey(target);
        if (key !== lastKey.current) {
            lastKey.current = key;
            started.current = false;
            setMinimized(false);
            setBusy(false);
            setStopping(false);
            setOutcome('idle');
            const label = target.kind === 'all' ? '전체 봇 시작'
                : target.kind === 'region' ? target.name
                : '봇 시작';
            const roster = rosterFor(target, profiles, regions);
            setJobs(roster);
            setJobMeta({total: roster.length, label, status: ''});
            return;
        }
        // 같은 대상·아직 시작 전: 프로필이 늦게 로드되면 대기열만 보충
        if (started.current || busy) return;
        const roster = rosterFor(target, profiles, regions);
        setJobs((prev) => {
            if (prev.length === roster.length && prev.every((j, i) => j.profile === roster[i].profile)) return prev;
            return roster;
        });
        setJobMeta((m) => ({...m, total: roster.length}));
    }, [target, profiles, regions, busy]);

    const start = async () => {
        if (!target) return;
        started.current = true;
        setBusy(true);
        setStopping(false);
        setOutcome('run');
        setJobs((prev) => prev.map((j) => ({...j, phase: 'queued', message: undefined})));
        setJobMeta((m) => ({...m, status: '프록시 갈아엎는중'}));
        try {
            if (target.kind === 'profiles') {
                await StartWarmup('*', target.names);
            } else {
                await StartWarmup(target.kind === 'all' ? '*' : target.id, []);
            }
        } catch (e) {
            onError(String(e));
            started.current = false;
            setBusy(false);
            setOutcome('idle');
            setJobMeta((m) => ({...m, status: ''}));
        }
    };

    const stop = () => {
        setStopping(true);
        StopWarmup();
    };

    const dismiss = () => {
        if (busy) {
            setMinimized(true);
            return;
        }
        onClose();
    };

    if (!target) return null;

    const doneN = jobs.filter((j) => terminal(j.phase)).length;
    const failN = jobs.filter((j) => j.phase === 'failed').length;
    const pct = jobMeta.total ? Math.round((doneN / jobMeta.total) * 100) : 0;
    const label = jobMeta.label || (target.kind === 'all' ? '전체 봇 시작' : target.kind === 'region' ? target.name : '봇 시작');
    const statusText = outcome === 'run'
        ? (stopping ? '중지 중' : (jobMeta.status?.includes('프록시') ? '프록시' : '실행 중'))
        : outcome === 'done' ? '완료'
            : outcome === 'failed' ? '실패'
                : outcome === 'stopped' ? '중지됨'
                    : '대기';

    return (
        <>
            {!minimized && (
                <div className="warm-modal-back" role="presentation" onClick={dismiss}>
                    <div className="warm-modal" role="dialog" aria-modal="true"
                         aria-label={label}
                         onClick={(e) => e.stopPropagation()}>
                        <div className="warm-sheet-head">
                            <h2>{label}</h2>
                            <span className={'warm-badge' + (outcome === 'run' ? (stopping ? ' stop' : ' run') : outcome === 'done' ? ' ok' : '')}>
                                {statusText}
                            </span>
                            <label className="warm-conc">동시 실행
                                <input type="number" min={1} max={10} value={concurrency} disabled={busy}
                                       onChange={async (e) => {
                                           const n = Number(e.target.value);
                                           setConcurrency(n);
                                           try {
                                               await SetWarmConcurrency(n);
                                           } catch (err) {
                                               onError(String(err));
                                           }
                                       }}/>
                            </label>
                            {!busy && outcome === 'idle' && (
                                <button type="button" className="act start" disabled={!jobMeta.total} onClick={start}>시작</button>
                            )}
                            {busy && <button type="button" className="act danger" disabled={stopping} onClick={stop}>중지</button>}
                            <button type="button" className="act" onClick={dismiss}
                                    title={busy ? '작업은 계속되고, 아래 표시로 다시 열 수 있습니다' : undefined}>
                                {busy ? '숨기기' : '닫기'}
                            </button>
                        </div>
                        <div className="warm-bar" aria-hidden="true"><i style={{width: pct + '%'}}/></div>
                        <p className="hint warm-meta">
                            {jobMeta.status && outcome === 'run' ? <>{jobMeta.status} · </> : null}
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

            {minimized && (
                <div className={'warm-dock' + (busy ? ' run' : '')}>
                    <button type="button" className="warm-dock-main" onClick={() => setMinimized(false)}
                            title="봇 진행 창 다시 열기">
                        <span className={'warm-badge' + (outcome === 'run' ? (stopping ? ' stop' : ' run') : outcome === 'done' ? ' ok' : '')}>
                            {statusText}
                        </span>
                        <b>{label}</b>
                        <span className="hint">{doneN}/{jobMeta.total}{failN > 0 ? ` · 실패 ${failN}` : ''}</span>
                    </button>
                    {busy ? (
                        <button type="button" className="warm-dock-stop" disabled={stopping} onClick={stop}>중지</button>
                    ) : (
                        <button type="button" className="warm-dock-stop" onClick={onClose}>닫기</button>
                    )}
                </div>
            )}
        </>
    );
}
