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
    | {kind: 'region', id: string, name: string};

const phaseLabel = (ph: string, msg?: string) => {
    if (ph === 'proxy') return msg || '프록시 갈아엎는중';
    if (ph === 'queued' && msg) return msg;
    return ({
        queued: '대기', running: '실행', wander: '둘러보기', hunt: '목표',
        done: '성공', failed: '실패', stopped: '중지', stopping: '중지 중', cancelled: '취소',
    } as Record<string, string>)[ph] || ph;
};

const targetKey = (t: WarmTarget | null) =>
    !t ? '' : t.kind === 'all' ? 'all' : `region:${t.id}`;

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
    const [jobs, setJobs] = useState<JobRow[]>([]);
    const [jobMeta, setJobMeta] = useState({done: 0, total: 0, fail: 0, label: '', status: ''});
    const [concurrency, setConcurrency] = useState(2);
    const lastTarget = useRef('');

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

    // 대상이 바뀔 때만 대기열을 다시 만든다 (프로필 폴링으로 리셋하지 않음)
    useEffect(() => {
        if (!target) {
            lastTarget.current = '';
            setMinimized(false);
            setBusy(false);
            setStopping(false);
            return;
        }
        const key = targetKey(target);
        if (key === lastTarget.current) return;
        lastTarget.current = key;
        setMinimized(false);
        setStopping(false);
        setBusy(false);
        const label = target.kind === 'all' ? '전체실행' : target.name;
        const roster = target.kind === 'all'
            ? profiles.filter((p) => regions.some((r) => r.name === p.group))
            : profiles.filter((p) => p.group === target.name);
        setJobs(roster.map((p) => ({
            profile: p.name || p.uuid || '',
            region: p.group || '',
            phase: 'queued',
        })));
        setJobMeta({done: 0, total: roster.length, fail: 0, label, status: ''});
    }, [target, profiles, regions]);

    const start = async () => {
        if (!target) return;
        setBusy(true);
        setStopping(false);
        setJobs((prev) => prev.map((j) => ({...j, phase: 'queued', message: undefined})));
        setJobMeta((m) => ({...m, done: 0, fail: 0, status: '프록시 갈아엎는중'}));
        try {
            await StartWarmup(target.kind === 'all' ? '*' : target.id, []);
        } catch (e) {
            onError(String(e));
            setBusy(false);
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

    const doneN = jobs.filter((j) => ['done', 'failed', 'stopped', 'cancelled'].includes(j.phase)).length;
    const failN = jobs.filter((j) => j.phase === 'failed').length;
    const pct = jobMeta.total ? Math.round((doneN / jobMeta.total) * 100) : 0;
    const label = jobMeta.label || (target.kind === 'all' ? '전체실행' : target.name);
    const statusText = busy
        ? (stopping ? '중지 중' : (jobMeta.status?.includes('프록시') ? '프록시' : '실행 중'))
        : (jobMeta.status || '대기');

    return (
        <>
            {!minimized && (
                <div className="warm-modal-back" role="presentation" onClick={dismiss}>
                    <div className="warm-modal" role="dialog" aria-modal="true"
                         aria-label={label}
                         onClick={(e) => e.stopPropagation()}>
                        <div className="warm-sheet-head">
                            <h2>{label}</h2>
                            <span className={'warm-badge' + (busy ? (stopping ? ' stop' : ' run') : '')}>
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
                            {!busy && <button type="button" className="act start" disabled={!jobMeta.total} onClick={start}>시작</button>}
                            {busy && <button type="button" className="act danger" disabled={stopping} onClick={stop}>중지</button>}
                            <button type="button" className="act" onClick={dismiss}
                                    title={busy ? '작업은 계속되고, 아래 표시로 다시 열 수 있습니다' : undefined}>
                                {busy ? '숨기기' : '닫기'}
                            </button>
                        </div>
                        <div className="warm-bar" aria-hidden="true"><i style={{width: pct + '%'}}/></div>
                        <p className="hint warm-meta">
                            {jobMeta.status ? <>{jobMeta.status} · </> : null}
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
                            title="쿠키쌓기 진행 창 다시 열기">
                        <span className={'warm-badge' + (busy ? (stopping ? ' stop' : ' run') : '')}>{statusText}</span>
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
