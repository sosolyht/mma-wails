import {useEffect, useRef, useState} from 'react';
import {Activity, CancelStartAll, CreateProfile, DeleteProfile, Headless, OpenLiveView, PauseProfile, Profiles, ProxyLabels, RenameProfile, ResumeProfile, SetHeadless, SetProfileProxy, StartAll, StartProfile, StopProfile, SystemUsage} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import {main} from '../wailsjs/go/models';
import Preview, {Hover} from './Preview';
import Log from './Log';
import Proxies from './Proxies';
import './App.css';

const REFRESH_MS = 3000;
const HOVER_MS = 350; // a passing pointer opens nothing

// the "start:progress" event; wails generates no type for events
type StartProgress = {done: number, total: number, wait: number};

function startedAt(seconds: number) {
    if (!seconds) return '';
    return new Date(seconds * 1000).toLocaleTimeString('ko-KR', {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
}

const GB = 1024 ** 3;

function Meter({label, percent, detail}: {label: string, percent: number, detail: string}) {
    return (
        <div className="meter">
            <span className="meter-label">{label}</span>
            <span className="track"><span className={percent >= 90 ? 'fill high' : 'fill'} style={{width: `${percent}%`}}/></span>
            <span className="meter-value">{detail}</span>
        </div>
    );
}

function App() {
    const [usage, setUsage] = useState<main.Usage>();
    // undefined: not loaded yet, null: Antibrow bridge unreachable
    const [profiles, setProfiles] = useState<main.Profile[] | null>();

    const [headless, setHeadless] = useState(false);
    const [busy, setBusy] = useState<Record<string, boolean>>({});
    const [error, setError] = useState('');
    const [newName, setNewName] = useState('');
    const [hover, setHover] = useState<Hover>();
    const hoverTimer = useRef<number>(undefined);

    const [entries, setEntries] = useState<main.LogEntry[]>([]);
    const [selected, setSelected] = useState('');
    const select = (uuid: string) => setSelected((s) => (s === uuid ? '' : uuid));
    const nameOf = (uuid: string) => profiles?.find((p) => p.uuid === uuid)?.name ?? uuid.slice(0, 8);

    useEffect(() => {
        const off = EventsOn('activity', (e: main.LogEntry) => setEntries((list) => [...list.slice(-2999), e]));
        Activity().then(setEntries).catch(() => {});
        return () => {
            off();
        };
    }, []);

    const openPreview = (uuid: string, element: HTMLElement) => {
        window.clearTimeout(hoverTimer.current);
        hoverTimer.current = window.setTimeout(
            () => setHover({uuid, row: element.getBoundingClientRect()}), HOVER_MS);
    };
    const closePreview = () => {
        window.clearTimeout(hoverTimer.current);
        setHover(undefined);
    };

    const chooseMode = (next: boolean) => {
        SetHeadless(next).then(() => setHeadless(next)).catch((e) => setError(`시작 방식을 저장하지 못했습니다: ${e}`));
    };

    // set while '전체 시작' runs
    const [batch, setBatch] = useState<StartProgress>();
    const stoppedIds = profiles?.filter((p) => !p.running).map((p) => p.uuid) ?? [];

    const startAll = async () => {
        closePreview();
        setError('');
        setBatch({done: 0, total: stoppedIds.length, wait: 0});
        const off = EventsOn('start:progress', (progress: StartProgress) => setBatch(progress));
        try {
            const failed = await StartAll(stoppedIds);
            if (failed.length) {
                setError(`${failed.length}개 시작 실패: ${failed.map((f) => `${nameOf(f.uuid)} (${f.message})`).join(', ')}`);
            }
            setProfiles(await Profiles());
        } catch (e) {
            setError(`전체 시작 실패: ${e}`);
        }
        off();
        setBatch(undefined);
    };

    const toggle = async (p: main.Profile) => {
        closePreview();
        setError('');
        setBusy((b) => ({...b, [p.uuid]: true}));
        try {
            await (p.running ? StopProfile(p.uuid) : StartProfile(p.uuid));
            setProfiles(await Profiles());
        } catch (e) {
            setError(`${p.name} ${p.running ? '정지' : '시작'} 실패: ${e}`);
        }
        setBusy((b) => ({...b, [p.uuid]: false}));
    };

    const refreshProfiles = async () => setProfiles(await Profiles());

    // one action on one row at a time
    const run = async (p: main.Profile, what: string, action: () => Promise<unknown>) => {
        closePreview();
        setError('');
        setBusy((b) => ({...b, [p.uuid]: true}));
        try {
            await action();
            await refreshProfiles();
        } catch (e) {
            setError(`${p.name} ${what} 실패: ${e}`);
        }
        setBusy((b) => ({...b, [p.uuid]: false}));
    };

    const [proxies, setProxies] = useState<string[]>([]);
    const [showProxies, setShowProxies] = useState(false);
    const loadProxies = () => ProxyLabels().then(setProxies).catch(() => {});
    useEffect(() => {
        loadProxies();
    }, []);

    // the row whose name is being edited, and the text in its box
    const [renaming, setRenaming] = useState<{uuid: string, text: string}>();
    const renamingRef = useRef(renaming);
    renamingRef.current = renaming;
    const rename = async (p: main.Profile, to: string) => {
        if (renamingRef.current?.uuid !== p.uuid) return; // already saved or cancelled
        renamingRef.current = undefined;
        setRenaming(undefined);
        if (!to.trim() || to.trim() === p.name) return;
        await run(p, '이름 변경', async () => {
            await RenameProfile(p.uuid, to.trim());
            if (selected === p.uuid) setSelected(to.trim());
        });
    };

    const [creating, setCreating] = useState(false);
    const create = async () => {
        const name = newName.trim();
        if (!name || creating) return;
        setError('');
        setCreating(true);
        try {
            await CreateProfile(name);
            setNewName('');
            setProfiles(await Profiles());
        } catch (e) {
            setError(`프로필 만들기 실패: ${e}`);
        }
        setCreating(false);
    };

    // the row whose 삭제 was pressed once; a second press deletes
    const [confirming, setConfirming] = useState('');
    const confirmTimer = useRef<number>(undefined);
    const askDelete = (p: main.Profile) => {
        closePreview();
        window.clearTimeout(confirmTimer.current);
        setConfirming(p.uuid);
        confirmTimer.current = window.setTimeout(() => setConfirming(''), 4000);
    };
    const remove = async (p: main.Profile) => {
        window.clearTimeout(confirmTimer.current);
        setConfirming('');
        setError('');
        setBusy((b) => ({...b, [p.uuid]: true}));
        try {
            await DeleteProfile(p.uuid);
            if (selected === p.uuid) setSelected('');
            setProfiles(await Profiles());
        } catch (e) {
            setError(`${p.name} 삭제 실패: ${e}`);
        }
        setBusy((b) => ({...b, [p.uuid]: false}));
    };

    useEffect(() => {
        Headless().then(setHeadless).catch(() => {});
        let stopped = false;
        let timer: number;
        const refresh = async () => {
            SystemUsage().then((u) => !stopped && setUsage(u)).catch(() => {});
            let next: main.Profile[] | null;
            try {
                next = await Profiles();
            } catch {
                next = null;
            }
            if (stopped) return;
            setProfiles(next);
            // scheduled after the answer, so slow calls never overlap
            timer = window.setTimeout(refresh, REFRESH_MS);
        };
        refresh();
        return () => {
            stopped = true;
            window.clearTimeout(timer);
        };
    }, []);

    const connection = profiles === undefined ? {dot: '', text: '확인 중'}
        : profiles === null ? {dot: 'off', text: '연결 안 됨'}
        : {dot: 'on', text: '연결됨'};
    const hovered = profiles?.find((p) => p.uuid === hover?.uuid);

    return (
        <div id="App">
            <main>
                <section className="card">
                    <header>
                        <h1>프로필</h1>
                        {profiles && profiles.length > 0 && (
                            <span className="count">켜짐 {profiles.filter((p) => p.running).length} / {profiles.length}</span>
                        )}
                        <span className="state"><span className={`dot ${connection.dot}`}/>Antibrow {connection.text}</span>
                    </header>

                    <div className="toolbar">
                        <span className="add-profile">
                            <input
                                placeholder="새 프로필 이름"
                                aria-label="새 프로필 이름"
                                value={newName}
                                disabled={creating}
                                onChange={(e) => setNewName(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && create()}
                            />
                            <button className="act" disabled={!newName.trim() || creating} onClick={create}>
                                {creating ? '만드는 중' : '만들기'}
                            </button>
                        </span>
                        <span id="mode-label">시작 방식</span>
                        <span className="segmented" role="group" aria-labelledby="mode-label">
                            <button aria-pressed={!headless} onClick={() => chooseMode(false)}>창 보기</button>
                            <button aria-pressed={headless} onClick={() => chooseMode(true)}>창 없이</button>
                        </span>
                        <button className="act" onClick={() => setShowProxies(true)}>
                            프록시{proxies.length > 0 && ` ${proxies.length}개`}
                        </button>
                        {batch ? (
                            <>
                                <span className="batch" role="status">
                                    {batch.done}/{batch.total} 시작
                                    {batch.wait > 0 && ` · 동시 실행 한도, ${batch.wait}초 후 계속`}
                                </span>
                                <button className="act" onClick={() => CancelStartAll()}>전체 시작 중지</button>
                            </>
                        ) : (
                            <button className="act start" disabled={!stoppedIds.length} onClick={startAll}>
                                전체 시작{stoppedIds.length > 0 && ` ${stoppedIds.length}`}
                            </button>
                        )}
                    </div>
                    {error && <p className="error" role="alert">{error}</p>}

                    {profiles === null && (
                        <div className="message">
                            <p>Antibrow에 연결할 수 없습니다</p>
                            <p>필수 프로그램(Node · Browser SDK) 설치를 확인해 주세요.</p>
                        </div>
                    )}
                    {profiles?.length === 0 && (
                        <div className="message">
                            <p>아직 프로필이 없습니다</p>
                            <p>위에 이름을 입력하고 만들기를 누르세요.</p>
                        </div>
                    )}
                    {profiles && profiles.length > 0 && (
                        <div className="rows" onScroll={closePreview}>
                        <table>
                            <thead>
                                <tr>
                                    <th>브라우저</th>
                                    <th>프록시</th>
                                    <th>시작</th>
                                    <th><span className="sr">동작</span></th>
                                </tr>
                            </thead>
                            <tbody>
                                {profiles.map((p) => (
                                    <tr key={p.uuid} tabIndex={0} aria-selected={selected === p.uuid}
                                        onClick={() => {
                                            closePreview(); // the log is what was asked for
                                            select(p.uuid);
                                        }}
                                        onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && select(p.uuid)}
                                        onMouseEnter={(e) => openPreview(p.uuid, e.currentTarget)}
                                        onMouseLeave={() => {
                                            closePreview();
                                            if (confirming === p.uuid) setConfirming('');
                                        }}
                                        onFocus={(e) => e.target === e.currentTarget && openPreview(p.uuid, e.currentTarget)}
                                        onBlur={closePreview}>
                                        <td className="name">
                                            <div className="name-in">
                                                <span className={p.paused ? 'dot paused' : p.running ? 'dot on' : 'dot'}
                                                      title={p.paused ? '일시정지' : p.running ? '켜짐' : '꺼짐'}/>
                                                {renaming?.uuid === p.uuid ? (
                                                    <input className="rename" autoFocus aria-label={`${p.name} 새 이름`} value={renaming.text}
                                                           onClick={(e) => e.stopPropagation()}
                                                           onChange={(e) => setRenaming({uuid: p.uuid, text: e.target.value})}
                                                           onKeyDown={(e) => {
                                                               e.stopPropagation();
                                                               if (e.key === 'Enter') rename(p, renaming.text);
                                                               if (e.key === 'Escape') {
                                                                   renamingRef.current = undefined;
                                                                   setRenaming(undefined);
                                                               }
                                                           }}
                                                           onBlur={() => rename(p, renaming.text)}/>
                                                ) : (
                                                    <>
                                                        <span className="label" title={p.name}>{p.name}</span>
                                                        {p.paused && <span className="tag">일시정지</span>}
                                                        {!p.running && (
                                                            <span className="tools" onMouseEnter={closePreview}>
                                                                <button className="edit" aria-label={`${p.name} 이름 변경`} title="이름 변경"
                                                                        disabled={busy[p.uuid]}
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            setRenaming({uuid: p.uuid, text: p.name});
                                                                        }}>✎</button>
                                                                {confirming === p.uuid ? (
                                                                    <button className="remove sure" autoFocus
                                                                            title="쿠키와 로그인 정보까지 지워지며 되돌릴 수 없습니다"
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                remove(p);
                                                                            }}>삭제 확인</button>
                                                                ) : (
                                                                    <button className="remove" aria-label={`${p.name} 삭제`}
                                                                            disabled={busy[p.uuid] || !!batch}
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                askDelete(p);
                                                                            }}>삭제</button>
                                                                )}
                                                            </span>
                                                        )}
                                                    </>
                                                )}
                                            </div>
                                        </td>
                                        <td>
                                            {p.running ? <span className="proxy-on" title="다음 시작부터 바꿀 수 있습니다">{p.proxy || '없음'}</span> : (
                                                <select className="proxy" aria-label={`${p.name} 프록시`} value={p.proxy}
                                                        disabled={busy[p.uuid]}
                                                        onMouseEnter={closePreview}
                                                        onClick={(e) => e.stopPropagation()}
                                                        onChange={(e) => run(p, '프록시 변경', () => SetProfileProxy(p.uuid, e.target.value))}>
                                                    <option value="">없음</option>
                                                    {p.proxy && !proxies.includes(p.proxy) && <option value={p.proxy}>{p.proxy}</option>}
                                                    {proxies.map((label) => <option key={label} value={label}>{label}</option>)}
                                                </select>
                                            )}
                                        </td>
                                        <td className="time">{startedAt(p.startTime)}</td>
                                        <td className="action">
                                            {p.viewUrl && (
                                                <button className="act ghost" title="Antibrow 라이브뷰 페이지를 엽니다"
                                                        onMouseEnter={closePreview} onClick={(e) => {
                                                            e.stopPropagation();
                                                            OpenLiveView(p.viewUrl);
                                                        }}>라이브뷰</button>
                                            )}
                                            {p.running && (
                                                <button className="act ghost" disabled={busy[p.uuid]}
                                                        onMouseEnter={closePreview} onClick={(e) => {
                                                            e.stopPropagation();
                                                            run(p, p.paused ? '다시 시작' : '일시정지',
                                                                () => p.paused ? ResumeProfile(p.uuid) : PauseProfile(p.uuid));
                                                        }}>{p.paused ? '계속' : '일시정지'}</button>
                                            )}
                                            <button className={p.running ? 'act' : 'act start'} disabled={busy[p.uuid] || (!!batch && !p.running)}
                                                    onMouseEnter={closePreview} onClick={(e) => {
                                                        e.stopPropagation();
                                                        toggle(p);
                                                    }}>
                                                {busy[p.uuid] ? (p.running ? '정지 중' : '시작 중') : p.running ? '정지' : '시작'}
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        </div>
                    )}
                </section>
                <Log entries={entries} name={nameOf} selected={selected} onAll={() => setSelected('')}/>
                {showProxies && <Proxies onClose={() => setShowProxies(false)} onChanged={() => {
                    loadProxies();
                    refreshProfiles().catch(() => {});
                }}/>}
                {hover && hovered && <Preview key={hovered.uuid} profile={hovered} row={hover.row}/>}
            </main>
            <footer>
                <Meter label="CPU" percent={Math.max(usage?.cpu ?? 0, 0)}
                       detail={usage && usage.cpu >= 0 ? `${usage.cpu}%` : '-'}/>
                <Meter label="RAM" percent={usage?.memTotal ? Math.round(100 * usage.memUsed / usage.memTotal) : 0}
                       detail={usage?.memTotal ? `${(usage.memUsed / GB).toFixed(1)} / ${(usage.memTotal / GB).toFixed(1)} GB` : '-'}/>
            </footer>
        </div>
    );
}

export default App;
