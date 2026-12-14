import {useEffect, useRef, useState} from 'react';
import {Activity, CancelStartAll, CheckProfileProxy, DeleteProfile, DuplicateProfile, ExportProfile, Headless, ImportProfile, OpenLiveView, PauseProfile, Profiles, ProxyLabels, ResumeProfile, SetHeadless, StartAll, StartProfile, StopProfile, SystemUsage} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import {main} from '../wailsjs/go/models';
import Preview, {Hover} from './Preview';
import Log from './Log';
import Proxies from './Proxies';
import ProfileSheet from './ProfileSheet';
import Flag from './Flag';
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

// The proxy column: where the profile comes out, as last checked.
function ProxyCell({p, checking, onCheck}: {p: main.Profile, checking: boolean, onCheck: () => void}) {
    if (!p.proxy) return <span className="via none">직접 연결</span>;
    const c = p.check;
    const recheck = (
        <button className="recheck" disabled={checking} title="프록시 연결 확인" aria-label={`${p.name} 프록시 연결 확인`}
                onClick={(e) => {
                    e.stopPropagation();
                    onCheck();
                }}>{checking ? '확인 중' : c ? '↻' : '확인'}</button>
    );
    if (!c) return <span className="via"><span className="via-host">{p.proxy}</span>{recheck}</span>;
    if (!c.ok) {
        return (
            <span className="via" title={`${p.proxy} · ${c.error}`}>
                <span className="via-bad">연결 안 됨</span><span className="via-host">{p.proxy}</span>{recheck}
            </span>
        );
    }
    return (
        <span className="via" title={`${p.proxy} · ${[c.city, c.country].filter(Boolean).join(', ')} · ${c.latencyMs}ms`}>
            <Flag code={c.countryCode} title={c.country}/>
            <span className="via-ip">{c.ip}</span>{recheck}
        </span>
    );
}

// A name not in use, for a copy: "이름 복사본", "이름 복사본 2", ...
function copyName(name: string, taken: string[]) {
    const base = `${name} 복사본`;
    let next = base;
    for (let n = 2; taken.includes(next); n++) next = `${base} ${n}`;
    return next;
}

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
    const [notice, setNotice] = useState('');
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

    // the create form ('') or the edit form of one profile
    const [sheet, setSheet] = useState<{name?: string}>();
    const openSheet = (name?: string) => {
        closePreview();
        setMenu('');
        setError('');
        setNotice('');
        setSheet({name});
    };
    const sheetSaved = async (name: string) => {
        const was = sheet?.name;
        setSheet(undefined);
        if (was && was !== name && selected === was) setSelected(name);
        await refreshProfiles().catch(() => {});
    };

    const groups = [...new Set((profiles ?? []).map((p) => p.group).filter(Boolean))].sort();
    const [group, setGroup] = useState('');
    const shown = profiles?.filter((p) => !group || p.group === group);
    // 전체 시작 starts what is in sight: the chosen group's stopped profiles
    const stoppedIds = shown?.filter((p) => !p.running).map((p) => p.uuid) ?? [];
    useEffect(() => {
        if (group && profiles && !profiles.some((p) => p.group === group)) setGroup(''); // the group is gone
    }, [group, profiles]);

    // the row whose ⋯ menu is open
    const [menu, setMenu] = useState('');
    const [menuUp, setMenuUp] = useState(false);
    useEffect(() => {
        if (!menu) return;
        const shut = (e: MouseEvent) => !(e.target as Element).closest?.('.menu-wrap') && setMenu('');
        const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMenu('');
        window.addEventListener('mousedown', shut);
        window.addEventListener('keydown', esc);
        return () => {
            window.removeEventListener('mousedown', shut);
            window.removeEventListener('keydown', esc);
        };
    }, [menu]);

    // 복제 makes the copy at once and opens it, so it can be named there
    const duplicate = (p: main.Profile) => {
        setMenu('');
        const to = copyName(p.name, (profiles ?? []).map((x) => x.name));
        run(p, '복제', async () => {
            await DuplicateProfile(p.uuid, to);
            setSheet({name: to});
        });
    };

    const exportProfile = (p: main.Profile) => {
        setMenu('');
        setNotice('');
        run(p, '내보내기', async () => {
            const path = await ExportProfile(p.uuid);
            if (path) setNotice(`${p.name}을(를) 내보냈습니다: ${path}`);
        });
    };

    const [importing, setImporting] = useState(false);
    const importProfile = async () => {
        setError('');
        setNotice('');
        setImporting(true);
        try {
            const name = await ImportProfile();
            if (name) {
                setNotice(`${name}을(를) 가져왔습니다`);
                await refreshProfiles();
            }
        } catch (e) {
            setError(`가져오기 실패: ${e}`);
        }
        setImporting(false);
    };

    // proxy checks under way, by profile; 프록시 확인 checks a few at a time
    const [checking, setChecking] = useState<Record<string, boolean>>({});
    const checkOne = async (p: main.Profile) => {
        setChecking((c) => ({...c, [p.uuid]: true}));
        try {
            await CheckProfileProxy(p.uuid);
        } catch (e) {
            setError(`${p.name} 프록시 확인 실패: ${e}`);
        }
        setChecking((c) => ({...c, [p.uuid]: false}));
        await refreshProfiles().catch(() => {});
    };
    const [checkAll, setCheckAll] = useState<{done: number, total: number}>();
    const checkAllProxies = async () => {
        const todo = (shown ?? []).filter((p) => p.proxy);
        setError('');
        setCheckAll({done: 0, total: todo.length});
        let next = 0;
        const worker = async () => {
            while (next < todo.length) {
                await checkOne(todo[next++]);
                setCheckAll((c) => c && {...c, done: c.done + 1});
            }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
        setCheckAll(undefined);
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
        setMenu('');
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
                            <button className="act new" disabled={profiles === null} onClick={() => openSheet()}>+ 새 프로필</button>
                            <button className="act ghost" disabled={importing || profiles === null} onClick={importProfile}
                                    title=".fpprofile 파일에서 프로필을 가져옵니다">{importing ? '가져오는 중' : '가져오기'}</button>
                            {groups.length > 0 && (
                                <select className="group-filter" aria-label="그룹" value={group} onChange={(e) => setGroup(e.target.value)}>
                                    <option value="">모든 그룹</option>
                                    {groups.map((g) => <option key={g} value={g}>{g}</option>)}
                                </select>
                            )}
                        </span>
                        {checkAll ? (
                            <span className="batch" role="status">프록시 확인 {checkAll.done}/{checkAll.total}</span>
                        ) : (
                            <button className="act" disabled={!shown?.some((p) => p.proxy)} onClick={checkAllProxies}
                                    title="보이는 프로필의 프록시를 모두 확인합니다">프록시 확인</button>
                        )}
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
                    {notice && !error && <p className="notice" role="status">{notice}</p>}

                    {profiles === null && (
                        <div className="message">
                            <p>Antibrow에 연결할 수 없습니다</p>
                            <p>필수 프로그램(Node · Browser SDK) 설치를 확인해 주세요.</p>
                        </div>
                    )}
                    {profiles?.length === 0 && (
                        <div className="message">
                            <p>아직 프로필이 없습니다</p>
                            <p>+ 새 프로필로 만들거나, 내보낸 .fpprofile 파일을 가져오세요.</p>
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
                                {shown!.map((p) => (
                                    <tr key={p.uuid} tabIndex={0} aria-selected={selected === p.uuid}
                                        onClick={() => {
                                            closePreview(); // the log is what was asked for
                                            select(p.uuid);
                                        }}
                                        onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && select(p.uuid)}
                                        onMouseEnter={(e) => openPreview(p.uuid, e.currentTarget)}
                                        onMouseLeave={() => {
                                            closePreview();
                                            if (confirming === p.uuid && menu !== p.uuid) setConfirming('');
                                        }}
                                        onFocus={(e) => e.target === e.currentTarget && openPreview(p.uuid, e.currentTarget)}
                                        onBlur={closePreview}>
                                        <td className="name">
                                            <div className="name-in">
                                                <span className={p.paused ? 'dot paused' : p.running ? 'dot on' : 'dot'}
                                                      title={p.paused ? '일시정지' : p.running ? '켜짐' : '꺼짐'}/>
                                                <span className="who">
                                                    <span className="label" title={p.note ? `${p.name} · ${p.note}` : p.name}>{p.name}</span>
                                                    {(p.group || p.tags?.length > 0 || p.device === 'android') && (
                                                        <span className="meta">
                                                            {p.group && <span className="grp">{p.group}</span>}
                                                            {p.device === 'android' && <span className="kind">안드로이드</span>}
                                                            {p.tags?.map((t) => <span key={t} className="hash">#{t}</span>)}
                                                        </span>
                                                    )}
                                                </span>
                                                {p.paused && <span className="tag">일시정지</span>}
                                                <span className="tools" onMouseEnter={closePreview}>
                                                    <button className="edit" aria-label={`${p.name} 수정`} title="수정"
                                                            disabled={busy[p.uuid]}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                openSheet(p.uuid);
                                                            }}>수정</button>
                                                    <span className="menu-wrap">
                                                        <button className="edit more" aria-label={`${p.name} 더 보기`} aria-haspopup="menu"
                                                                aria-expanded={menu === p.uuid} disabled={busy[p.uuid]}
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    setConfirming('');
                                                                    // near the bottom of the list it opens upward, never cut off
                                                                    const button = e.currentTarget.getBoundingClientRect();
                                                                    const list = e.currentTarget.closest('.rows')?.getBoundingClientRect();
                                                                    setMenuUp(!!list && button.bottom + 110 > list.bottom);
                                                                    setMenu((m) => (m === p.uuid ? '' : p.uuid));
                                                                }}>⋯</button>
                                                        {menu === p.uuid && (
                                                            <span className={menuUp ? 'menu up' : 'menu'} role="menu" onClick={(e) => e.stopPropagation()}>
                                                                <button role="menuitem" onClick={() => duplicate(p)}
                                                                        title="설정은 같고 지문과 브라우저 데이터는 새로 만듭니다">복제</button>
                                                                <button role="menuitem" disabled={p.running} onClick={() => exportProfile(p)}
                                                                        title={p.running ? '정지한 뒤 내보낼 수 있습니다' : '쿠키·로그인·지문까지 파일 하나로 저장합니다'}>내보내기</button>
                                                                {confirming === p.uuid ? (
                                                                    <button role="menuitem" className="danger sure" autoFocus onClick={() => remove(p)}
                                                                            title="쿠키와 로그인 정보까지 지워지며 되돌릴 수 없습니다">삭제 확인</button>
                                                                ) : (
                                                                    <button role="menuitem" className="danger" disabled={p.running || !!batch}
                                                                            title={p.running ? '정지한 뒤 삭제할 수 있습니다' : undefined}
                                                                            onClick={() => askDelete(p)}>삭제</button>
                                                                )}
                                                            </span>
                                                        )}
                                                    </span>
                                                </span>
                                            </div>
                                        </td>
                                        <td className="proxy-cell" onMouseEnter={closePreview}>
                                            <ProxyCell p={p} checking={!!checking[p.uuid]} onCheck={() => checkOne(p)}/>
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
                {sheet && <ProfileSheet key={sheet.name ?? ''} editing={sheet.name} proxies={proxies} groups={groups}
                                        lastCheck={profiles?.find((p) => p.uuid === sheet.name)?.check ?? undefined}
                                        onClose={() => setSheet(undefined)} onSaved={sheetSaved}/>}
                {hover && hovered && !sheet && <Preview key={hovered.uuid} profile={hovered} row={hover.row}/>}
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
