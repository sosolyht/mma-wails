import {useEffect, useRef, useState} from 'react';
import {FinishCycleThenStop, RepeatState, StartRepeat, StartRepeatProfiles, StartWarmup, StopRepeat, StopWarmup} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import ConfirmModal from './ConfirmModal';
import {
    approxMin, cycleSegments, hhmm, minutesLeft, overallPercent, repeatActive, repeatLines, shouldApplyRead,
    type RepeatStatus,
} from './repeatFormat';
import './WarmSheet.css';

type ProfileLite = {uuid?: string, name?: string, group?: string};
type RegionLite = {id: string, name: string};

type WarmProgress = {
    index: number, total: number, profile: string, region?: string, phase: string,
    seconds: number, actionCount: number, message: string,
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
        done: '완료', failed: '실패', stopped: '중지', stopping: '중지 중', cancelled: '취소',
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

// 반복 상태를 문장 대신 표시로 보여 준다: 상태 점, 사이클 칸, 진행 막대, 시각 카드
function RepeatPanel({rep, now}: {rep: RepeatStatus, now: number}) {
    const resting = rep.phase === 'resting';
    const segs = cycleSegments(rep);
    const cyclePct = rep.cycleTotal > 0 ? Math.round((rep.cycleDone / rep.cycleTotal) * 100) : 0;
    const total = overallPercent(rep);
    return (
        <div className="rp">
            <div className="rp-top">
                <span className={'rp-state ' + (resting ? 'rest' : 'run')}><i/>{resting ? '휴식 중' : '실행 중'}</span>
                <span className="rp-cycle">사이클 <b>{rep.cycle}</b>{rep.cycles > 0 ? ` / ${rep.cycles}` : ' · 무한'}</span>
                {rep.label && <span className="rp-label">{rep.label}</span>}
            </div>
            {segs.length > 0 && (
                <div className="rp-segs" aria-label={`사이클 ${rep.cycle}/${rep.cycles}`}>
                    {segs.map((s, i) => <i key={i} className={s}/>)}
                </div>
            )}
            <div className="rp-tiles">
                {resting ? (
                    <div className="rp-tile wide">
                        <span className="rp-k">다음 사이클까지</span>
                        <b className="rp-v">{rep.nextCycleAt ? `${minutesLeft(rep.nextCycleAt, now)}분` : '-'}</b>
                        <span className="rp-s">{rep.nextCycleAt ? `${hhmm(rep.nextCycleAt)} 시작 예상` : '시각 계산 중'}</span>
                    </div>
                ) : (
                    <div className="rp-tile wide">
                        <span className="rp-k">이번 사이클</span>
                        <b className="rp-v">{rep.cycleDone}<small> / {rep.cycleTotal}</small></b>
                        <div className="rp-mini"><i style={{width: cyclePct + '%'}}/></div>
                        <span className="rp-s">
                            실행 중 {rep.cycleRunning}
                            {rep.cycleEndsAt ? ` · ${approxMin(Math.ceil((rep.cycleEndsAt - now) / 60000))} 남음 (${hhmm(rep.cycleEndsAt)} 종료)` : ''}
                        </span>
                    </div>
                )}
                {!resting && rep.nextCycleAt > 0 && (
                    <div className="rp-tile">
                        <span className="rp-k">다음 시작</span>
                        <b className="rp-v">{hhmm(rep.nextCycleAt)}</b>
                        <span className="rp-s">{rep.cycleEndsAt ? `휴식 ${approxMin((rep.nextCycleAt - rep.cycleEndsAt) / 60000)}` : '휴식 후'}</span>
                    </div>
                )}
                {rep.cycles > 0 && rep.allEndsAt > 0 && (
                    <div className="rp-tile">
                        <span className="rp-k">전체 종료</span>
                        <b className="rp-v">{hhmm(rep.allEndsAt)}</b>
                        <div className="rp-mini"><i style={{width: total + '%'}}/></div>
                        <span className="rp-s">{total}% · {approxMin(Math.ceil((rep.allEndsAt - now) / 60000))} 뒤</span>
                    </div>
                )}
            </div>
            {rep.updatePending && (
                <p className="rp-note">업데이트 대기 중{rep.updateVersion ? ' ' + rep.updateVersion : ''} → 휴식 들어가면 설치</p>
            )}
        </div>
    );
}

export default function WarmSheet({target, profiles, regions, concurrencyLimit, onClose, onError, onBusy, onRepeatActive}: {
    target: WarmTarget | null,
    profiles: ProfileLite[],
    regions: RegionLite[],
    concurrencyLimit?: number,
    onClose: () => void,
    onError: (msg: string) => void,
    onBusy?: (busy: boolean) => void,
    // 앱이 켜질 때 반복이 이미 돌고 있으면 알려서 창을 열게 한다
    onRepeatActive?: () => void,
}) {
    const [busyLocal, setBusy] = useState(false);
    const [rep, setRep] = useState<RepeatStatus | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const [repeatOn, setRepeatOn] = useState(false);
    const [infinite, setInfinite] = useState(false);
    const [cycleN, setCycleN] = useState('3');
    const [restMin, setRestMin] = useState('60');
    const [starting, setStarting] = useState(false);
    const [askStop, setAskStop] = useState(false);
    const repActive = repeatActive(rep);
    const busy = busyLocal || repActive || starting;
    const [stopping, setStopping] = useState(false);
    const [minimized, setMinimized] = useState(false);
    const [outcome, setOutcome] = useState<Outcome>('idle');
    const [jobs, setJobs] = useState<JobRow[]>([]);
    const [jobMeta, setJobMeta] = useState({total: 0, label: '', status: ''});
    const lastKey = useRef('');
    const started = useRef(false); // 시작 후엔 프로필 폴링으로 대기열을 다시 만들지 않음

    useEffect(() => {
        onBusy?.(busy);
    }, [busy, onBusy]);

    // 반복 상태: 켜질 때 한 번 읽고, 이후 이벤트로 맞춘다
    useEffect(() => {
        let alive = true;
        const apply = (w: RepeatStatus) => {
            if (!alive) return;
            setRep(w);
            setNow(Date.now());
        };
        let seq = 0; // 이벤트가 올 때마다 +1: 이벤트가 항상 이긴다
        const read = (errorOnly: boolean) => {
            const at = seq;
            return RepeatState().then((w) => {
                if (!alive || !w) return;
                const r = w as unknown as RepeatStatus;
                if (shouldApplyRead(at, seq)) apply(r);
                else if (errorOnly) setRep((prev) => (prev ? {...prev, repeatError: r.repeatError} : prev));
            }).catch(() => {});
        };
        const off = EventsOn('repeat:state', (w: RepeatStatus) => {
            seq++;
            apply(w);
            // 이벤트에는 실패 사유가 없다: 멈췄으면 한 번 더 읽어 사유만 가져온다
            if (w.phase === 'idle') read(true);
        });
        read(false);
        return () => {
            alive = false;
            off();
        };
    }, []);

    // 이미 돌고 있는 반복을 처음 보면 창을 연다 (target 이 없을 때만 App 이 반응)
    const announced = useRef(false);
    useEffect(() => {
        if (repActive && !announced.current) {
            announced.current = true;
            if (!target) onRepeatActive?.();
        }
        if (!repActive) announced.current = false;
    }, [repActive, target, onRepeatActive]);

    // 남은 분이 이벤트 사이에도 줄어들게 30초마다 다시 그린다
    useEffect(() => {
        if (!repActive) return;
        const t = setInterval(() => setNow(Date.now()), 30000);
        return () => clearInterval(t);
    }, [repActive]);

    useEffect(() => {
        if (!repActive) setStopping(false);
    }, [repActive]);

    // 새 사이클이 시작되면 목록을 대기로 되돌린다
    const repCycle = rep?.phase === 'running' ? rep.cycle : 0;
    useEffect(() => {
        if (repCycle > 0) setJobs((prev) => prev.map((j) => ({...j, phase: 'queued', message: undefined})));
    }, [repCycle]);

    useEffect(() => {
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
        const cycles = infinite ? 0 : Math.floor(Number(cycleN));
        const rest = Math.floor(Number(restMin));
        const useRepeat = repeatOn;
        if (useRepeat) {
            if (!infinite && !(cycles >= 1)) {
                onError('사이클 수는 1 이상이어야 합니다');
                return;
            }
            if (!(rest === 0 || rest >= 5)) {
                onError('휴식은 없음(0) 또는 5분 이상이어야 합니다');
                return;
            }
        }
        const limit = concurrencyLimit && concurrencyLimit > 0 ? concurrencyLimit : 0;
        // 반복은 한도보다 많으면 사이클마다 한도까지만 돌므로 막지 않는다 (사이클 1 은 한 번 실행이라 막는다)
        if (limit > 0 && jobMeta.total > limit && !(useRepeat && cycles !== 1)) {
            onError(`동시실행 한도가 ${limit}개입니다`);
            return;
        }
        started.current = true;
        setBusy(true);
        setStopping(false);
        setOutcome('run');
        setJobs((prev) => prev.map((j) => ({...j, phase: 'queued', message: undefined})));
        setJobMeta((m) => ({...m, status: '프록시 갈아엎는중'}));
        if (useRepeat) setStarting(true);
        try {
            if (useRepeat) {
                await (target.kind === 'profiles'
                    ? StartRepeatProfiles(target.names, cycles, rest)
                    : StartRepeat(target.kind === 'all' ? '*' : target.id, cycles, rest));
            } else if (target.kind === 'profiles') {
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
        } finally {
            setStarting(false);
        }
    };

    const stop = () => {
        setStopping(true);
        if (starting || repActive) StopRepeat();
        else StopWarmup();
    };

    const finishCycle = () => {
        FinishCycleThenStop();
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
    const pct = repActive && rep && rep.cycleTotal > 0
        ? Math.round((rep.cycleDone / rep.cycleTotal) * 100)
        : jobMeta.total ? Math.round((doneN / jobMeta.total) * 100) : 0;
    const label = jobMeta.label || (target.kind === 'all' ? '전체 봇 시작' : target.kind === 'region' ? target.name : '봇 시작');
    const statusText = repActive
        ? (rep?.phase === 'resting' ? '휴식 중' : rep?.phase === 'starting' ? '시작하는 중…'
            : rep?.phase === 'resuming' ? '이어가기 대기 중…' : stopping ? '중지 중' : '반복 중')
        : outcome === 'run'
        ? (stopping ? '중지 중' : (jobMeta.status?.includes('프록시') ? '프록시' : '실행 중'))
        : outcome === 'done' ? '완료'
            : outcome === 'failed' ? '실패'
                : outcome === 'stopped' ? '중지됨'
                    : '대기';

    return (
        <>
            <ConfirmModal open={askStop} title="반복 중지" danger confirmLabel="중지"
                          message="반복을 멈추고 돌고 있는 브라우저를 모두 끕니다. 남은 사이클은 하지 않습니다."
                          onCancel={() => setAskStop(false)}
                          onConfirm={() => {
                              setAskStop(false);
                              stop();
                          }}/>
            {!minimized && (
                <div className="warm-modal-back" role="presentation" onClick={dismiss}>
                    <div className="warm-modal" role="dialog" aria-modal="true"
                         aria-label={label}
                         onClick={(e) => e.stopPropagation()}>
                        <div className="warm-sheet-head">
                            <h2>{label}</h2>
                            <span className={'warm-badge' + ((outcome === 'run' || repActive) ? (stopping ? ' stop' : ' run') : outcome === 'done' ? ' ok' : '')}>
                                {statusText}
                            </span>
                            {!busy && outcome === 'idle' && (
                                <button type="button" className="act start" disabled={!jobMeta.total} onClick={start}>시작</button>
                            )}
                            {repActive && (rep?.phase === 'running') && (
                                <button type="button" className="act" disabled={stopping} onClick={finishCycle}
                                        title="지금 사이클이 끝나면 쉬지 않고 멈춥니다">이번 사이클까지</button>
                            )}
                            {busy && <button type="button" className="act danger" disabled={stopping}
                                             onClick={starting || repActive ? () => setAskStop(true) : stop}>중지</button>}
                            <button type="button" className="act" onClick={dismiss}
                                    title={busy ? '작업은 계속되고, 아래 표시로 다시 열 수 있습니다' : undefined}>
                                {busy ? '숨기기' : '닫기'}
                            </button>
                        </div>
                        {!busy && outcome === 'idle' && (
                            <div className="warm-repeat">
                                <label className="warm-check">
                                    <input type="checkbox" checked={repeatOn} disabled={busy}
                                           onChange={(e) => setRepeatOn(e.target.checked)}/>
                                    반복
                                </label>
                                {repeatOn && (
                                    <>
                                        <label className="warm-conc">사이클
                                            <input type="number" min={1} step={1} value={cycleN} disabled={infinite || busy}
                                                   onChange={(e) => setCycleN(e.target.value)}/>
                                        </label>
                                        <label className="warm-check">
                                            <input type="checkbox" checked={infinite} disabled={busy}
                                                   onChange={(e) => setInfinite(e.target.checked)}/>
                                            무한
                                        </label>
                                        <label className="warm-conc">휴식(분)
                                            <input type="number" min={0} step={1} value={restMin} disabled={busy}
                                                   onChange={(e) => setRestMin(e.target.value)}/>
                                        </label>
                                    </>
                                )}
                            </div>
                        )}
                        {repActive && rep && (
                            (rep.phase === 'running' || rep.phase === 'resting')
                                ? <RepeatPanel rep={rep} now={now}/>
                                : (
                                    <div className="warm-repeat-info">
                                        {repeatLines(rep, now).map((l, i) => <p key={i}>{l}</p>)}
                                    </div>
                                )
                        )}
                        {!repActive && rep?.repeatError && <p className="error">{rep.repeatError}</p>}
                        <div className="warm-bar" aria-hidden="true"><i style={{width: pct + '%'}}/></div>
                        <p className="hint warm-meta">
                            {jobMeta.status && outcome === 'run' ? <>{jobMeta.status} · </> : null}
                            {repActive && rep
                                ? `이번 사이클 ${rep.cycleDone}/${rep.cycleTotal}`
                                : `${doneN}/${jobMeta.total}`}
                            {failN > 0 && ` · 실패 ${failN}`}
                            {' · '}끝나면 클린 + 지문 재생성
                        </p>
                        <ul className="warm-jobs">
                            {jobs.filter((j) => !repActive || j.phase !== 'queued').map((j) => (
                                <li key={j.profile}>
                                    {j.region && <span className="warm-rg" title={j.region}>{j.region}</span>}
                                    <span className="warm-name" title={j.profile}>{j.profile}</span>
                                    <span className={'warm-st ' + j.phase} title={j.message || undefined}>{phaseLabel(j.phase, j.message)}</span>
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
                        <span className={'warm-badge' + ((outcome === 'run' || repActive) ? (stopping ? ' stop' : ' run') : outcome === 'done' ? ' ok' : '')}>
                            {statusText}
                        </span>
                        <b>{label}</b>
                        <span className="hint">{repActive && rep ? `${rep.cycleDone}/${rep.cycleTotal}` : `${doneN}/${jobMeta.total}`}{failN > 0 ? ` · 실패 ${failN}` : ''}</span>
                    </button>
                    {busy ? (
                        <button type="button" className="warm-dock-stop" disabled={stopping}
                                onClick={starting || repActive ? () => setAskStop(true) : stop}>중지</button>
                    ) : (
                        <button type="button" className="warm-dock-stop" onClick={onClose}>닫기</button>
                    )}
                </div>
            )}
        </>
    );
}
