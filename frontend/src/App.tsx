import {useEffect, useRef, useState} from 'react';
import {Account, Activity, CancelStartAll, CheckProfileProxy, DeleteProfile, DuplicateProfile, ExportProfile, Headless, ImportProfile, PauseProfile, Profiles, ProxyLabels, ResumeProfile, SetHeadless, StartAll, StartProfile, StopProfile, SystemUsage} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import {main} from '../wailsjs/go/models';
import Flag from './Flag';
import Icon from './Icon';
import LiveScreen from './LiveScreen';
import Log from './Log';
import ProfileForm, {FormTab} from './ProfileForm';
import Proxies from './Proxies';
import QuickCreate from './QuickCreate';
import Regions from './Regions';
import Settings from './Settings';
import {proxyName} from './managed';
import logo from './assets/logo.png';
import './App.css';

const REFRESH_MS = 3000;
const GB = 1024 ** 3;

// the "start:progress" event; wails generates no type for events
type StartProgress = {done: number, total: number, wait: number};

type Page = 'profiles' | 'regions' | 'proxies' | 'settings';
const PAGES: [Page, 'profiles' | 'map' | 'proxy' | 'settings', string][] = [
    ['profiles', 'profiles', '프로필'], ['regions', 'map', '지역'],
    ['proxies', 'proxy', '프록시'], ['settings', 'settings', '설정'],
];

function startedAt(seconds: number) {
    if (!seconds) return '';
    return new Date(seconds * 1000).toLocaleTimeString('ko-KR', {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
}

// A name not in use, for a copy: "이름 복사본", "이름 복사본 2", ...
function copyName(name: string, taken: string[]) {
    const base = `${name} 복사본`;
    let next = base;
    for (let n = 2; taken.includes(next); n++) next = `${base} ${n}`;
    return next;
}

// Where the profile comes out, as last checked.
function Exit({p, checking}: {p: main.Profile, checking: boolean}) {
    if (!p.proxy) return <span className="exit-line">직접 연결</span>;
    const c = p.check;
    const via = proxyName(p.proxy);
    if (checking) return <span className="exit-line">프록시 확인 중…</span>;
    if (!c) return <span className="exit-line"><span className="mono">{via}</span></span>;
    if (!c.ok) {
        return <span className="exit-line" title={`${via} · ${c.error}`}><b className="bad">연결 안 됨</b><span className="mono">{via}</span></span>;
    }
    return (
        <span className="exit-line" title={`${via} · ${[c.city, c.country].filter(Boolean).join(', ')} · ${c.latencyMs}ms`}>
            <Flag code={c.countryCode} title={c.country}/><span className="mono">{c.ip}</span>
        </span>
    );
}

function Card({p, open, busy, checking, locked, onOpen, onToggle}: {
    p: main.Profile, open: boolean, busy: boolean, checking: boolean, locked: boolean, onOpen: () => void, onToggle: () => void,
}) {
    const what = busy ? (p.running ? '정지 중' : '시작 중') : p.running ? '정지' : '시작';
    return (
        <li className="card" tabIndex={0} aria-current={open || undefined} onClick={onOpen}
            onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && onOpen()}>
            <span className="card-device" title={p.device === 'android' ? '안드로이드' : 'Windows'}>
                <Icon name={p.device === 'android' ? 'phone' : 'desktop'}/>
            </span>
            <span className="card-body">
                <span className="card-name" title={p.note ? `${p.name} · ${p.note}` : p.name}>{p.name}</span>
                <Exit p={p} checking={checking}/>
                {p.running && (
                    <span className="pills">
                        <span className={p.paused ? 'pill wait' : 'pill live'}>{p.paused ? '일시정지' : `켜짐 ${startedAt(p.startTime)}`}</span>
                    </span>
                )}
            </span>
            <button className={p.running ? 'power on' : 'power'} disabled={busy || locked} title={what} aria-label={`${p.name} ${what}`}
                    aria-busy={busy} onClick={(e) => {
                        e.stopPropagation();
                        onToggle();
                    }}>
                <Icon name={p.running ? 'stop' : 'play'}/>
            </button>
        </li>
    );
}

function Meter({label, percent, detail}: {label: string, percent: number, detail: string}) {
    return (
        <span className="meter">
            <span className="meter-label">{label}</span>
            <span className="track"><span className={percent >= 90 ? 'fill high' : 'fill'} style={{width: `${percent}%`}}/></span>
            <span className="meter-value">{detail}</span>
        </span>
    );
}

function App() {
    const [page, setPage] = useState<Page>('profiles');
    const [usage, setUsage] = useState<main.Usage>();
    // undefined: not loaded yet, null: Antibrow bridge unreachable
    const [profiles, setProfiles] = useState<main.Profile[] | null>();
    const refreshProfiles = async () => setProfiles(await Profiles());

    const [headless, setHeadless] = useState(false);
    const [busy, setBusy] = useState<Record<string, boolean>>({});
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const clearMessages = () => {
        setError('');
        setNotice('');
    };

    const [entries, setEntries] = useState<main.LogEntry[]>([]);
    const nameOf = (uuid: string) => profiles?.find((p) => p.uuid === uuid)?.name ?? uuid;
    useEffect(() => {
        const off = EventsOn('activity', (e: main.LogEntry) => setEntries((list) => [...list.slice(-2999), e]));
        Activity().then(setEntries).catch(() => {});
        return () => {
            off();
        };
    }, []);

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

    const [proxies, setProxies] = useState<string[]>([]);
    const loadProxies = () => ProxyLabels().then(setProxies).catch(() => {});
    // the plan; undefined until it is known, and while Antibrow cannot be reached
    const [account, setAccount] = useState<main.Account>();
    useEffect(() => {
        loadProxies();
        Account().then(setAccount).catch(() => {});
    }, []);

    const chooseMode = (next: boolean) => {
        SetHeadless(next).then(() => setHeadless(next)).catch((e) => setError(`시작 방식을 저장하지 못했습니다: ${e}`));
    };

    // ---- what the middle and right columns show ----

    // the open profile, or '' for a new one; the round makes the form load afresh
    const [open, setOpen] = useState('');
    const [round, setRound] = useState(0);
    const [tab, setTab] = useState<FormTab>('identity');
    const dirty = useRef(false);
    // where to go once unsaved changes are given up
    const [pending, setPending] = useState<string>();
    const show = (uuid: string) => {
        dirty.current = false;
        setPending(undefined);
        setConfirming(false);
        setOpen(uuid);
        setRound((n) => n + 1);
        setPage('profiles');
    };
    const go = (uuid: string) => {
        if (uuid === open) setPending(undefined);
        else if (dirty.current) setPending(uuid);
        else show(uuid);
    };
    const current = profiles?.find((p) => p.uuid === open);

    // ---- actions on one profile ----

    const run = async (uuid: string, what: string, action: () => Promise<unknown>) => {
        clearMessages();
        setBusy((b) => ({...b, [uuid]: true}));
        try {
            await action();
            await refreshProfiles();
        } catch (e) {
            setError(`${uuid} ${what} 실패: ${e}`);
        }
        setBusy((b) => ({...b, [uuid]: false}));
    };
    const toggle = (p: main.Profile) => run(p.uuid, p.running ? '정지' : '시작', () => (p.running ? StopProfile(p.uuid) : StartProfile(p.uuid)));

    const saved = async (name: string, start: boolean) => {
        show(name);
        clearMessages();
        await refreshProfiles().catch(() => {});
        if (start) run(name, '시작', () => StartProfile(name));
    };

    // 복제 makes the copy at once and opens it, so it can be named there
    const duplicate = (p: main.Profile) => {
        const to = copyName(p.name, (profiles ?? []).map((x) => x.name));
        run(p.uuid, '복제', async () => {
            await DuplicateProfile(p.uuid, to);
            go(to);
        });
    };

    const quickDone = async ({names, error: why}: main.QuickResult) => {
        clearMessages();
        await refreshProfiles().catch(() => {});
        if (why) setError(names.length ? `${names.length}개를 만든 뒤 멈췄습니다: ${why}` : `빠른 생성 실패: ${why}`);
        else if (names.length === 1 && !dirty.current) show(names[0]);
        else if (names.length) setNotice(`${names.length}개를 만들었습니다`);
    };
    const exportProfile = (p: main.Profile) => run(p.uuid, '내보내기', async () => {
        const path = await ExportProfile(p.uuid);
        if (path) setNotice(`${p.name}을(를) 내보냈습니다: ${path}`);
    });

    const [importing, setImporting] = useState(false);
    const importProfile = async () => {
        clearMessages();
        setImporting(true);
        try {
            const name = await ImportProfile();
            if (name) {
                setNotice(`${name}을(를) 가져왔습니다`);
                await refreshProfiles();
                go(name);
            }
        } catch (e) {
            setError(`가져오기 실패: ${e}`);
        }
        setImporting(false);
    };

    // 삭제 was pressed once; a second press deletes
    const [confirming, setConfirming] = useState(false);
    const confirmTimer = useRef<number>(undefined);
    const remove = (p: main.Profile) => {
        window.clearTimeout(confirmTimer.current);
        if (!confirming) {
            setConfirming(true);
            confirmTimer.current = window.setTimeout(() => setConfirming(false), 4000);
            return;
        }
        setConfirming(false);
        run(p.uuid, '삭제', async () => {
            await DeleteProfile(p.uuid);
            show('');
        });
    };

    // ---- the list ----

    const [query, setQuery] = useState('');
    const q = query.trim().toLowerCase();
    const shown = (profiles ?? []).filter((p) => !q || [p.name, p.note].some((t) => t?.toLowerCase().includes(q)));
    // 전체 시작 starts what is in sight
    const stoppedIds = shown.filter((p) => !p.running).map((p) => p.uuid);
    // set while 전체 시작 runs
    const [batch, setBatch] = useState<StartProgress>();
    const startAll = async () => {
        clearMessages();
        setBatch({done: 0, total: stoppedIds.length, wait: 0});
        const off = EventsOn('start:progress', (progress: StartProgress) => setBatch(progress));
        try {
            const failed = await StartAll(stoppedIds);
            if (failed.length) {
                setError(`${failed.length}개 시작 실패: ${failed.map((f) => `${nameOf(f.uuid)} (${f.message})`).join(', ')}`);
            }
            await refreshProfiles();
        } catch (e) {
            setError(`전체 시작 실패: ${e}`);
        }
        off();
        setBatch(undefined);
    };

    // proxy checks under way, by profile; 프록시 확인 checks a few at a time
    const [checking, setChecking] = useState<Record<string, boolean>>({});
    const [checkAll, setCheckAll] = useState<{done: number, total: number}>();
    const checkAllProxies = async () => {
        const todo = shown.filter((p) => p.proxy);
        clearMessages();
        setCheckAll({done: 0, total: todo.length});
        let next = 0;
        const worker = async () => {
            while (next < todo.length) {
                const p = todo[next++];
                setChecking((c) => ({...c, [p.uuid]: true}));
                try {
                    await CheckProfileProxy(p.uuid);
                } catch (e) {
                    setError(`${p.name} 프록시 확인 실패: ${e}`);
                }
                setChecking((c) => ({...c, [p.uuid]: false}));
                await refreshProfiles().catch(() => {});
                setCheckAll((c) => c && {...c, done: c.done + 1});
            }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
        setCheckAll(undefined);
    };

    const connection = profiles === undefined ? {dot: '', text: '확인 중'}
        : profiles === null ? {dot: 'off', text: '연결 안 됨'}
        : {dot: 'on', text: '연결됨'};

    return (
        <div id="App">
            <nav className="rail" aria-label="메뉴">
                <span className="brand" title={`Antibrow ${connection.text}`}>
                    <img src={logo} alt="병무청"/><span className={`dot ${connection.dot}`}/>
                </span>
                {PAGES.map(([id, icon, label]) => (
                    <button key={id} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}>
                        <Icon name={icon} size={22}/>{label}
                    </button>
                ))}
                {account && (
                    <span className="plan" title={account.expiresAt ? `만료일 ${new Date(account.expiresAt).toLocaleDateString('ko-KR')}` : undefined}>
                        <b>{account.plan ? account.plan[0].toUpperCase() + account.plan.slice(1) : '요금제'}</b>동시 {account.concurrency}개
                    </span>
                )}
            </nav>

            <main>
                {/* pages stay mounted, so what was being typed is there on return */}
                <div className="columns" hidden={page !== 'profiles'}>
                    <section className="list" aria-label="프로필 목록">
                        <header>
                            <h1>프로필</h1>
                            {!!profiles?.length && <span className="count">켜짐 {profiles.filter((p) => p.running).length} / {profiles.length}</span>}
                        </header>
                        <div className="list-tools">
                            <label className="search">
                                <Icon name="search"/>
                                <input type="search" aria-label="프로필 검색" value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)}/>
                            </label>
                        </div>
                        <div className="list-tools">
                            <button className="primary grow" disabled={profiles === null} onClick={() => go('')}><Icon name="plus"/>새 프로필</button>
                            <QuickCreate profiles={profiles ?? []} proxies={proxies} disabled={!profiles}
                                         onStep={() => refreshProfiles().catch(() => {})} onDone={quickDone}/>
                            <button className="square" disabled={importing || profiles === null} onClick={importProfile}
                                    title=".fpprofile 파일 가져오기" aria-label="프로필 가져오기"><Icon name="import"/></button>
                        </div>
                        <div className="list-tools">
                            {batch ? (
                                <button className="act grow" onClick={() => CancelStartAll()}
                                        title={batch.wait > 0 ? `동시 실행 한도, ${batch.wait}초 후 계속` : undefined}>
                                    {batch.done}/{batch.total} {batch.wait > 0 ? `대기 ${batch.wait}초` : '시작 중'} · 중지
                                </button>
                            ) : (
                                <button className="act start grow" disabled={!stoppedIds.length} onClick={startAll}>
                                    전체 시작{stoppedIds.length > 0 && ` ${stoppedIds.length}`}
                                </button>
                            )}
                            <button className="act grow" disabled={!!checkAll || !shown.some((p) => p.proxy)} onClick={checkAllProxies}
                                    title="보이는 프로필의 프록시를 모두 확인합니다">
                                {checkAll ? `확인 ${checkAll.done}/${checkAll.total}` : '프록시 확인'}
                            </button>
                        </div>
                        {profiles === null && <p className="message"><b>Antibrow에 연결할 수 없습니다</b>Node와 Browser SDK 설치를 확인해 주세요.</p>}
                        {profiles?.length === 0 && <p className="message"><b>아직 프로필이 없습니다</b>오른쪽에서 첫 프로필을 만들어 보세요.</p>}
                        {!!profiles?.length && !shown.length && <p className="message"><b>찾는 프로필이 없습니다</b>검색어를 바꿔 보세요.</p>}
                        <ul className="cards">
                            {shown.map((p) => (
                                <Card key={p.uuid} p={p} open={p.uuid === open} busy={!!busy[p.uuid]} checking={!!checking[p.uuid]}
                                      locked={!!batch && !p.running} onOpen={() => go(p.uuid)} onToggle={() => toggle(p)}/>
                            ))}
                        </ul>
                    </section>

                    <ProfileForm key={`${open}/${round}`} editing={open || undefined} profile={current} proxies={proxies}
                                 paid={!!account && account.concurrency > 1} tab={tab} onTab={setTab}
                                 onDirty={(d) => {
                                     dirty.current = d;
                                 }}
                                 onSaved={saved} onChecked={() => refreshProfiles().catch(() => {})}
                                 leaving={pending !== undefined && (
                                     <div className="leaving" role="alert">
                                         <span>저장하지 않은 내용이 있습니다</span>
                                         <button className="act" onClick={() => setPending(undefined)}>계속 편집</button>
                                         <button className="act warn" onClick={() => show(pending)}>버리고 이동</button>
                                     </div>
                                 )}
                                 screen={current && page === 'profiles' && <LiveScreen profile={current}/>}
                                 actions={current && (
                                     <div className="info-actions">
                                         {current.running && (
                                             <button className="act" disabled={busy[open]} onClick={() => run(open, current.paused ? '다시 시작' : '일시정지',
                                                 () => (current.paused ? ResumeProfile(open) : PauseProfile(open)))}>{current.paused ? '계속' : '일시정지'}</button>
                                         )}
                                         <button className="act" disabled={busy[open]} onClick={() => duplicate(current)}
                                                 title="설정은 같고 지문과 브라우저 데이터는 새로 만듭니다">복제</button>
                                         <button className="act" disabled={busy[open] || current.running} onClick={() => exportProfile(current)}
                                                 title={current.running ? '정지한 뒤 내보낼 수 있습니다' : '쿠키·로그인·지문까지 파일 하나로 저장합니다'}>내보내기</button>
                                         <button className={confirming ? 'act warn' : 'act danger'} disabled={busy[open] || current.running || !!batch}
                                                 title={current.running ? '정지한 뒤 삭제할 수 있습니다' : '쿠키와 로그인 정보까지 지워지며 되돌릴 수 없습니다'}
                                                 onClick={() => remove(current)}>{confirming ? '삭제 확인' : '삭제'}</button>
                                     </div>
                                 )}/>
                </div>
                <div className="page" hidden={page !== 'regions'}>
                    <Regions profiles={profiles ?? []}/>
                </div>
                <div className="page" hidden={page !== 'proxies'}>
                    <Proxies onChanged={() => {
                        loadProxies();
                        refreshProfiles().catch(() => {});
                    }}/>
                </div>
                <div className="page" hidden={page !== 'settings'}>
                    <Settings account={account} connection={connection} headless={headless} onMode={chooseMode}/>
                </div>

                {(error || notice) && (
                    <div className={error ? 'toast bad' : 'toast'} role={error ? 'alert' : 'status'}>
                        <span>{error || notice}</span>
                        <button aria-label="알림 닫기" onClick={clearMessages}>✕</button>
                    </div>
                )}
                <Log entries={entries} name={nameOf} selected={open}>
                    <span className="meters">
                        <Meter label="CPU" percent={Math.max(usage?.cpu ?? 0, 0)} detail={usage && usage.cpu >= 0 ? `${usage.cpu}%` : '-'}/>
                        <Meter label="RAM" percent={usage?.memTotal ? Math.round(100 * usage.memUsed / usage.memTotal) : 0}
                               detail={usage?.memTotal ? `${(usage.memUsed / GB).toFixed(1)} / ${(usage.memTotal / GB).toFixed(1)} GB` : '-'}/>
                    </span>
                </Log>
            </main>
        </div>
    );
}

export default App;
