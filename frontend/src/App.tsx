import {useEffect, useRef, useState} from 'react';
import {Account, Activity, CancelStartAll, CheckProfileProxy, DeleteProfile, DuplicateProfile, ExportProfile, Headless, ImportProfile, PauseProfile, Profiles, ProxyLabels, Regions as ListRegions, ResumeProfile, SetHeadless, StartAll, StartProfile, StopProfile, SystemUsage} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import {main} from '../wailsjs/go/models';
import Card from './Card';
import Icon from './Icon';
import LiveScreen from './LiveScreen';
import Log from './Log';
import Menu, {Page} from './Menu';
import ProfileForm, {FormTab} from './ProfileForm';
import Proxies from './Proxies';
import QuickCreate from './QuickCreate';
import Regions from './Regions';
import Settings from './Settings';
import Usage from './Usage';
import ConfirmModal from './ConfirmModal';
import WarmSheet, {WarmTarget} from './WarmSheet';
import {CHECK_AT_ONCE, CONFIRM_MS, LOG_LINES, REFRESH_MS} from './config';
import {copyName} from './format';
import './App.css';

// 전체 시작 진행 상황 ("start:progress" 이벤트)
type StartProgress = {done: number, total: number, wait: number};

function App() {
    const [page, setPage] = useState<Page>('profiles');
    const [usage, setUsage] = useState<main.Usage>();
    // undefined: 아직 읽는 중, null: Antibrow 연결 안 됨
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
        const off = EventsOn('activity', (e: main.LogEntry) => setEntries((list) => [...list.slice(1 - LOG_LINES), e]));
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
            // 응답을 받은 뒤에 예약해야 요청이 겹치지 않는다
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
    const [regionList, setRegionList] = useState<{id: string, name: string}[]>([]);
    const loadRegions = () => ListRegions().then((list) => {
        setRegionList((list ?? []).map((r) => ({id: r.id, name: r.name})));
    }).catch(() => {});
    const [regionFilter, setRegionFilter] = useState(''); // '' = 전체
    const [warmTarget, setWarmTarget] = useState<WarmTarget | null>(null);
    const [warmBusy, setWarmBusy] = useState(false);
    // 요금제. 아직 모르거나 연결이 안 되면 undefined
    const [account, setAccount] = useState<main.Account>();
    useEffect(() => {
        loadProxies();
        loadRegions();
        Account().then(setAccount).catch(() => {});
    }, []);

    const chooseMode = (next: boolean) => {
        SetHeadless(next).then(() => setHeadless(next)).catch((e) => setError(`시작 방식을 저장하지 못했습니다: ${e}`));
    };

    // ---- 열려 있는 프로필 ----

    // 열린 프로필의 uuid, 새 프로필이면 ''. round가 바뀌면 폼을 새로 그린다
    const [open, setOpen] = useState('');
    const [round, setRound] = useState(0);
    const [tab, setTab] = useState<FormTab>('identity');
    const dirty = useRef(false);
    // '버리고 이동'을 누르면 열 프로필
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

    // ---- 프로필 하나에 하는 일 ----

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

    // 바로 복제하고 열어서 이름을 고칠 수 있게 한다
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

    // 삭제는 두 번 눌러야 지워진다
    const [confirming, setConfirming] = useState(false);
    const confirmTimer = useRef<number>(undefined);
    const remove = (p: main.Profile) => {
        window.clearTimeout(confirmTimer.current);
        if (!confirming) {
            setConfirming(true);
            confirmTimer.current = window.setTimeout(() => setConfirming(false), CONFIRM_MS);
            return;
        }
        setConfirming(false);
        run(p.uuid, '삭제', async () => {
            await DeleteProfile(p.uuid);
            show('');
        });
    };

    // ---- 프로필 목록 ----

    const [query, setQuery] = useState('');
    const [picked, setPicked] = useState<Record<string, boolean>>({});
    const q = query.trim().toLowerCase();
    const shown = (profiles ?? []).filter((p) => {
        if (regionFilter && p.group !== regionFilter) return false;
        return !q || [p.name, p.note].some((t) => t?.toLowerCase().includes(q));
    });
    const pickedIds = shown.filter((p) => picked[p.uuid]).map((p) => p.uuid);
    const allShownPicked = shown.length > 0 && shown.every((p) => picked[p.uuid]);
    const togglePick = (uuid: string, on: boolean) => setPicked((m) => ({...m, [uuid]: on}));
    const togglePickAll = () => {
        if (allShownPicked) {
            setPicked((m) => {
                const next = {...m};
                for (const p of shown) delete next[p.uuid];
                return next;
            });
            return;
        }
        setPicked((m) => {
            const next = {...m};
            for (const p of shown) next[p.uuid] = true;
            return next;
        });
    };
    const [deleteAsk, setDeleteAsk] = useState<main.Profile[]>();
    const [deleting, setDeleting] = useState(false);
    const askDeletePicked = () => {
        const targets = shown.filter((p) => picked[p.uuid]);
        if (!targets.length) return;
        const running = targets.filter((p) => p.running);
        if (running.length) {
            setError(`켜진 프로필은 먼저 정지하세요: ${running.map((p) => p.name).join(', ')}`);
            return;
        }
        setDeleteAsk(targets);
    };
    const confirmDeletePicked = async () => {
        const targets = deleteAsk;
        if (!targets?.length) return;
        setDeleting(true);
        clearMessages();
        let fail = 0;
        for (const p of targets) {
            try {
                await DeleteProfile(p.uuid);
            } catch {
                fail++;
            }
        }
        setPicked({});
        setDeleteAsk(undefined);
        setDeleting(false);
        if (targets.some((p) => p.uuid === open)) show('');
        await refreshProfiles().catch(() => {});
        if (fail) setError(`${fail}개 삭제 실패`);
        else setNotice(`${targets.length}개 삭제했습니다`);
    };
    // 브라우저 전체 시작은 검색·지역 필터에 걸린 프로필만
    const stoppedIds = shown.filter((p) => !p.running).map((p) => p.uuid);
    const warmableCount = regionFilter
        ? (profiles ?? []).filter((p) => p.group === regionFilter).length
        : (profiles ?? []).filter((p) => regionList.some((r) => r.name === p.group)).length;
    const openWarm = () => {
        if (warmBusy) {
            setError('이미 쿠키쌓기가 실행 중입니다. 아래 표시를 눌러 창을 여세요.');
            return;
        }
        if (regionFilter) {
            const r = regionList.find((x) => x.name === regionFilter);
            if (r) setWarmTarget({kind: 'region', id: r.id, name: r.name});
            return;
        }
        setWarmTarget({kind: 'all'});
    };
    // 전체 시작 중일 때만 값이 있다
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

    // 프록시를 확인 중인 프로필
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
        await Promise.all(Array.from({length: CHECK_AT_ONCE}, worker));
        setCheckAll(undefined);
    };

    const connection = profiles === undefined ? {dot: '', text: '확인 중'}
        : profiles === null ? {dot: 'off', text: '연결 안 됨'}
        : {dot: 'on', text: '연결됨'};

    return (
        <div id="App">
            <Menu page={page} onPage={(p) => {
                setPage(p);
                if (p === 'profiles') loadRegions();
            }} account={account} connection={connection}/>

            <main>
                {/* 메뉴를 옮겨도 입력하던 내용이 남도록 숨기기만 한다 */}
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
                            <select className="region-filter" aria-label="지역 필터" value={regionFilter}
                                    onChange={(e) => setRegionFilter(e.target.value)}
                                    onFocus={() => loadRegions()}>
                                <option value="">전체 지역</option>
                                {regionList.map((r) => (
                                    <option key={r.id} value={r.name}>{r.name}</option>
                                ))}
                            </select>
                        </div>
                        <div className="list-tools pair">
                            <button className="primary" disabled={!warmableCount || warmBusy} onClick={openWarm}
                                    title={warmBusy ? '이미 쿠키쌓기 실행 중' : (regionFilter ? `「${regionFilter}」 쿠키쌓기` : '모든 지역 쿠키쌓기 (전체실행)')}>
                                {warmBusy ? '쿠키쌓기 실행 중' : (regionFilter ? '쿠키쌓기' : '전체 쿠키쌓기')}
                                {!warmBusy && warmableCount > 0 && ` ${warmableCount}`}
                            </button>
                            <button className="act" disabled={!!checkAll || !shown.some((p) => p.proxy)} onClick={checkAllProxies}
                                    title="보이는 프로필의 프록시를 모두 확인합니다">
                                {checkAll ? `확인 ${checkAll.done}/${checkAll.total}` : '프록시 확인'}
                            </button>
                        </div>
                        <div className="list-tools pair">
                            <button className="act" disabled={profiles === null} onClick={() => go('')}><Icon name="plus"/>새 프로필</button>
                            <div className="pair-right">
                                <QuickCreate profiles={profiles ?? []} proxies={proxies} disabled={!profiles}
                                             onStep={() => refreshProfiles().catch(() => {})} onDone={quickDone}/>
                                <button className="square" disabled={importing || profiles === null} onClick={importProfile}
                                        title=".fpprofile 파일 가져오기" aria-label="프로필 가져오기"><Icon name="import"/></button>
                            </div>
                        </div>
                        <div className="list-tools pair">
                            {batch ? (
                                <button className="act" onClick={() => CancelStartAll()}
                                        title={batch.wait > 0 ? `동시 실행 한도, ${batch.wait}초 후 계속` : undefined}>
                                    {batch.done}/{batch.total} {batch.wait > 0 ? `대기 ${batch.wait}초` : '시작 중'} · 중지
                                </button>
                            ) : (
                                <button className="act" disabled={!stoppedIds.length} onClick={startAll}
                                        title="쿠키쌓기 없이 브라우저만 엽니다">
                                    브라우저 열기{stoppedIds.length > 0 && ` ${stoppedIds.length}`}
                                </button>
                            )}
                            <button className="act danger" disabled={!pickedIds.length || !!batch} onClick={askDeletePicked}
                                    title="선택한 프로필 삭제">
                                선택 삭제{pickedIds.length > 0 && ` ${pickedIds.length}`}
                            </button>
                        </div>
                        {!!shown.length && (
                            <div className="list-tools pick-bar">
                                <label className="pick-all">
                                    <input type="checkbox" checked={allShownPicked} onChange={togglePickAll}
                                           aria-label="보이는 프로필 전체 선택"/>
                                    전체 선택
                                </label>
                                {pickedIds.length > 0 && <span className="hint">{pickedIds.length}개 선택</span>}
                            </div>
                        )}
                        {profiles === null && <p className="message"><b>Antibrow에 연결할 수 없습니다</b>Node와 Browser SDK 설치를 확인해 주세요.</p>}
                        {profiles?.length === 0 && <p className="message"><b>아직 프로필이 없습니다</b>오른쪽에서 첫 프로필을 만들어 보세요.</p>}
                        {!!profiles?.length && !shown.length && <p className="message"><b>찾는 프로필이 없습니다</b>검색어를 바꿔 보세요.</p>}
                        <ul className="cards">
                            {shown.map((p) => (
                                <Card key={p.uuid} p={p} open={p.uuid === open} busy={!!busy[p.uuid]} checking={!!checking[p.uuid]}
                                      locked={!!batch && !p.running} selected={!!picked[p.uuid]}
                                      onSelect={(on) => togglePick(p.uuid, on)}
                                      onOpen={() => go(p.uuid)} onToggle={() => toggle(p)}/>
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

                <WarmSheet target={warmTarget} profiles={profiles ?? []} regions={regionList}
                           onClose={() => setWarmTarget(null)}
                           onBusy={setWarmBusy}
                           onError={(msg) => setError(msg)}/>

                <ConfirmModal open={!!deleteAsk} title="프로필 삭제"
                              message={`선택한 ${deleteAsk?.length ?? 0}개 프로필을 삭제할까요? 되돌릴 수 없습니다.`}
                              confirmLabel="삭제" danger busy={deleting}
                              onConfirm={confirmDeletePicked}
                              onCancel={() => { if (!deleting) setDeleteAsk(undefined); }}/>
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
                    <Usage usage={usage}/>
                </Log>
            </main>
        </div>
    );
}

export default App;
