import {DragEvent, useEffect, useMemo, useState} from 'react';
import {DeleteRegion, ImportPlaces, MovePlaces, PlaceCatalog, Regions as ListRegions, SavePlace, SaveRegion} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import {main} from '../wailsjs/go/models';
import ConfirmModal from './ConfirmModal';
import './Regions.css';

type WarmSettings = {
    minutesMin: number, minutesMax: number, wanderRatio: number,
    stayMin: number, stayMax: number, images: boolean,
};
type Place = {gdid: string, name: string};
type Listed = {gdid: string, name: string, groupId: string, groupName: string};
type RegionDraft = {
    id: string, name: string, keywords: string[], targetGdids: string[], places: Place[],
    warm: WarmSettings, updatedAt: string,
};
type ProfileLite = {uuid?: string, name?: string, group?: string};

const emptyWarm = (): WarmSettings => ({
    minutesMin: 4, minutesMax: 9, wanderRatio: 0.65, stayMin: 12, stayMax: 55, images: false,
});

const blank = (): RegionDraft => ({
    id: '', name: '', keywords: [], targetGdids: [], places: [], warm: emptyWarm(), updatedAt: '',
});

const placesOf = (r: {places?: Place[], targetGdids?: string[]}): Place[] => {
    if (r.places?.length) return r.places.map((p) => ({gdid: p.gdid || '', name: p.name || ''}));
    return (r.targetGdids || []).map((gdid) => ({gdid, name: ''}));
};

const labelOf = (p: {name?: string, gdid: string}) => p.name || p.gdid;

export default function Regions({profiles}: {profiles: ProfileLite[]}) {
    const [regions, setRegions] = useState<RegionDraft[]>([]);
    const [catalog, setCatalog] = useState<Listed[]>([]);
    const [sel, setSel] = useState('');
    const [draft, setDraft] = useState<RegionDraft>(blank());
    const [kwText, setKwText] = useState('');
    const [placeName, setPlaceName] = useState('');
    const [placeGdid, setPlaceGdid] = useState('');
    const [importText, setImportText] = useState('');
    const [filter, setFilter] = useState('');
    const [picked, setPicked] = useState<Record<string, boolean>>({});
    const [drop, setDrop] = useState('');
    const [error, setError] = useState('');
    const [note, setNote] = useState('');
    const [askDelete, setAskDelete] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [moving, setMoving] = useState(false);

    const asDraft = (r: main.Region | RegionDraft): RegionDraft => ({
        id: r.id || '',
        name: r.name || '',
        keywords: r.keywords || [],
        warm: {...emptyWarm(), ...(r.warm || {})},
        targetGdids: r.targetGdids || [],
        places: placesOf(r),
        updatedAt: r.updatedAt || '',
    });

    const asListed = (p: main.ListedPlace | Listed): Listed => ({
        gdid: p.gdid || '', name: p.name || '', groupId: p.groupId || '', groupName: p.groupName || '',
    });

    const open = (r: RegionDraft) => {
        setSel(r.id);
        setDraft(asDraft(r));
        setKwText((r.keywords || []).join('\n'));
        setError('');
        setNote('');
    };

    const reload = () => Promise.all([ListRegions(), PlaceCatalog()]).then(([list, places]) => {
        const next = (list ?? []).map(asDraft);
        setRegions(next);
        setCatalog((places ?? []).map(asListed));
        if (!sel && next[0]) open(next[0]);
        else if (sel) {
            const r = next.find((x) => x.id === sel);
            if (r) setDraft((cur) => ({...cur, places: r.places, targetGdids: r.targetGdids}));
        }
    }).catch((e) => setError(String(e)));

    useEffect(() => {
        reload();
    }, []);

    useEffect(() => EventsOn('regions:changed', () => {
        Promise.all([ListRegions(), PlaceCatalog()]).then(([list, places]) => {
            setRegions((list ?? []).map(asDraft));
            setCatalog((places ?? []).map(asListed));
        }).catch(() => {});
    }), []);

    useEffect(() => EventsOn('places:changed', () => {
        PlaceCatalog().then((places) => setCatalog((places ?? []).map(asListed))).catch(() => {});
    }), []);

    const countIn = (name: string) => profiles.filter((p) => p.group === name).length;
    const placeCount = (id: string) => catalog.filter((p) => p.groupId === id).length;

    const free = useMemo(() => {
        const q = filter.trim();
        return catalog
            .filter((p) => !p.groupId)
            .filter((p) => !q || labelOf(p).includes(q) || p.gdid.includes(q))
            .sort((a, b) => labelOf(a).localeCompare(labelOf(b), 'ko'));
    }, [catalog, filter]);

    const assigned = useMemo(() => catalog
        .filter((p) => p.groupId === sel)
        .sort((a, b) => labelOf(a).localeCompare(labelOf(b), 'ko')), [catalog, sel]);

    const pickedIds = () => Object.keys(picked).filter((id) => picked[id]);

    const toggle = (gdid: string) => setPicked((cur) => ({...cur, [gdid]: !cur[gdid]}));

    const dragIds = (gdid: string) => (picked[gdid] ? pickedIds() : [gdid]);

    const onDragStart = (e: DragEvent, gdid: string) => {
        e.dataTransfer.setData('text/plain', JSON.stringify(dragIds(gdid)));
        e.dataTransfer.effectAllowed = 'move';
    };

    const readDrag = (e: DragEvent) => {
        try {
            const ids = JSON.parse(e.dataTransfer.getData('text/plain'));
            return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
        } catch {
            return [];
        }
    };

    const move = async (ids: string[], groupId: string) => {
        if (!ids.length || moving) return;
        setMoving(true);
        setError('');
        setNote('');
        try {
            await MovePlaces(ids, groupId);
            setPicked({});
            await reload();
        } catch (e) {
            setError(String(e));
            if (String(e).includes('다른 PC')) reload();
        }
        setMoving(false);
    };

    const allowDrop = (e: DragEvent, key: string) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDrop(key);
    };

    const addManual = async () => {
        setError('');
        setNote('');
        try {
            await SavePlace(placeGdid, placeName);
            setPlaceName('');
            setPlaceGdid('');
            await reload();
        } catch (e) {
            setError(String(e));
        }
    };

    const importPlaces = async () => {
        setError('');
        setNote('');
        try {
            const got = await ImportPlaces(importText);
            const skip = got.skipped ? ` · 건너뜀 ${got.skipped}` : '';
            setNote(`${(got.places || []).length}개 가져옴${skip}`);
            setImportText('');
            await reload();
        } catch (e) {
            setError(String(e));
        }
    };

    const save = async () => {
        setError('');
        setNote('');
        try {
            const saved = await SaveRegion(main.Region.createFrom({
                ...draft,
                keywords: kwText.split('\n'),
                places: draft.places,
                targetGdids: draft.places.map((p) => p.gdid),
            }));
            setSel(saved.id);
            const list = await ListRegions();
            const next = (list ?? []).map(asDraft);
            setRegions(next);
            const r = next.find((x) => x.id === saved.id);
            if (r) open(r);
        } catch (e) {
            setError(String(e));
            if (String(e).includes('다른 PC')) reload();
        }
    };

    const remove = async () => {
        if (!draft.id || !askDelete) return;
        setDeleting(true);
        setError('');
        try {
            await DeleteRegion(draft.id);
            setSel('');
            setDraft(blank());
            setKwText('');
            setAskDelete(false);
            await reload();
        } catch (e) {
            setError(String(e));
            if (String(e).includes('다른 PC')) reload();
        }
        setDeleting(false);
    };

    const w = draft.warm || emptyWarm();
    const chosen = pickedIds();

    return (
        <div className="regions">
            <aside className="regions-list">
                <header>
                    <h1>그룹</h1>
                    <button type="button" className="act" onClick={() => {
                        setSel('');
                        setDraft(blank());
                        setKwText('');
                        setNote('');
                    }}>+ 그룹</button>
                </header>
                <ul>
                    {regions.map((r) => (
                        <li key={r.id}>
                            <button type="button"
                                    className={`${sel === r.id ? 'on' : ''} ${drop === r.id ? 'drop' : ''}`}
                                    onClick={() => open(r)}
                                    onDragOver={(e) => allowDrop(e, r.id)}
                                    onDragLeave={() => setDrop('')}
                                    onDrop={(e) => {
                                        e.preventDefault();
                                        setDrop('');
                                        move(readDrag(e), r.id);
                                    }}>
                                <strong>{r.name}</strong>
                                <span className="hint">{placeCount(r.id)}곳 · {countIn(r.name)}개</span>
                            </button>
                        </li>
                    ))}
                </ul>
            </aside>

            <section className={`places-bin ${drop === 'free' ? 'drop' : ''}`}
                     onDragOver={(e) => allowDrop(e, 'free')}
                     onDragLeave={() => setDrop('')}
                     onDrop={(e) => {
                         e.preventDefault();
                         setDrop('');
                         move(readDrag(e), '');
                     }}>
                <header>
                    <h1>가져온 플레이스</h1>
                    <span className="hint">미배정 {catalog.filter((p) => !p.groupId).length}</span>
                </header>
                <label>찾기
                    <input value={filter} onChange={(e) => setFilter(e.target.value)}/>
                </label>
                <div className="places-actions">
                    <button type="button" className="act" disabled={!sel || !chosen.length || moving}
                            onClick={() => move(chosen, sel)}>이 그룹에 넣기</button>
                    <button type="button" className="act" disabled={!chosen.length || moving}
                            onClick={() => move(chosen, '')}>미배정으로</button>
                </div>
                {free.length === 0 && <p className="hint">미배정 플레이스가 없습니다</p>}
                <ul>
                    {free.map((p) => (
                        <li key={p.gdid} draggable onDragStart={(e) => onDragStart(e, p.gdid)}
                            className={picked[p.gdid] ? 'on' : ''} onClick={() => toggle(p.gdid)}>
                            <strong>{labelOf(p)}</strong>
                            <span className="hint">{p.gdid}</span>
                        </li>
                    ))}
                </ul>
                <div className="places-add">
                    <label>이름
                        <input value={placeName} onChange={(e) => setPlaceName(e.target.value)}/>
                    </label>
                    <label>플레이스 id
                        <input value={placeGdid} onChange={(e) => setPlaceGdid(e.target.value)}/>
                    </label>
                    <button type="button" className="act" onClick={addManual}>창고에 넣기</button>
                </div>
                <label>스마트플레이스 JSON <span className="hint">목록을 붙여 넣으면 등록 중단·숨김은 빼고 창고에만 넣습니다</span>
                    <textarea rows={5} value={importText} onChange={(e) => setImportText(e.target.value)}/>
                </label>
                <button type="button" className="act" onClick={importPlaces}>JSON 가져오기</button>
            </section>

            <section className="regions-edit">
                <header>
                    <h1>{draft.id ? draft.name || '그룹' : '새 그룹'}</h1>
                    <button type="button" className="act" onClick={save}>저장</button>
                    {draft.id && <button type="button" className="act danger" onClick={() => setAskDelete(true)}>삭제</button>}
                </header>

                <div className="regions-panel">
                    <label>이름
                        <input value={draft.name} onChange={(e) => setDraft({...draft, name: e.target.value})}/>
                    </label>
                    <label>키워드 <span className="hint">한 줄에 하나 · 목표 플레이스 찾을 때(후반). 둘러보기는 설정 랜덤 키워드</span>
                        <textarea rows={5} value={kwText} onChange={(e) => setKwText(e.target.value)}/>
                    </label>

                    <div className={`places ${drop === 'group' ? 'drop' : ''}`}
                         onDragOver={(e) => draft.id && allowDrop(e, 'group')}
                         onDragLeave={() => setDrop('')}
                         onDrop={(e) => {
                             e.preventDefault();
                             setDrop('');
                             if (draft.id) move(readDrag(e), draft.id);
                         }}>
                        <div className="places-head">이 그룹 플레이스 <span className="hint">끌어다 놓거나 골라서 옮깁니다</span></div>
                        {assigned.length === 0 && <p className="hint">아직 없음</p>}
                        <ul>
                            {assigned.map((p) => (
                                <li key={p.gdid} draggable onDragStart={(e) => onDragStart(e, p.gdid)}
                                    className={picked[p.gdid] ? 'on' : ''} onClick={() => toggle(p.gdid)}>
                                    <strong>{labelOf(p)}</strong>
                                    <span className="hint">{p.gdid}</span>
                                    <button type="button" className="act" onClick={(e) => {
                                        e.stopPropagation();
                                        move([p.gdid], '');
                                    }}>빼기</button>
                                </li>
                            ))}
                        </ul>
                    </div>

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
                    <label className="check">
                        <input type="checkbox" checked={!!w.images}
                               onChange={(e) => setDraft({...draft, warm: {...w, images: e.target.checked}})}/>
                        이미지·영상·폰트·CSS 받기 <span className="hint">끄면 프록시 절약 · 기본 끔</span>
                    </label>
                </div>

                {error && <p className="error" role="alert">{error}</p>}
                {note && <p className="hint">{note}</p>}
                <p className="hint">프로필 폼의 그룹을 이 이름과 같게 고르면 대상이 됩니다. 봇 시작은 프로필 화면에서 실행합니다.</p>
            </section>

            <ConfirmModal open={askDelete} title="그룹 삭제"
                          message={`「${draft.name || '이 그룹'}」을 삭제할까요? 들어 있던 플레이스는 가져온 목록으로 돌아갑니다.`}
                          confirmLabel="삭제" danger busy={deleting}
                          onConfirm={remove}
                          onCancel={() => { if (!deleting) setAskDelete(false); }}/>
        </div>
    );
}
