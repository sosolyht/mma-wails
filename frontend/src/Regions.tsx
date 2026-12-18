import {useEffect, useState} from 'react';
import {DeleteRegion, Regions as ListRegions, SaveRegion} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import {main} from '../wailsjs/go/models';
import ConfirmModal from './ConfirmModal';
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

const emptyWarm = (): WarmSettings => ({
    minutesMin: 4, minutesMax: 9, wanderRatio: 0.65, stayMin: 12, stayMax: 55, images: false,
});

const blank = (): RegionDraft => ({
    id: '', name: '', keywords: [], targetGdids: [], warm: emptyWarm(), updatedAt: '',
});

// 지역 마스터 데이터만 편집. 봇 실행은 프로필 화면.
export default function Regions({profiles}: {profiles: ProfileLite[]}) {
    const [regions, setRegions] = useState<RegionDraft[]>([]);
    const [sel, setSel] = useState('');
    const [draft, setDraft] = useState<RegionDraft>(blank());
    const [kwText, setKwText] = useState('');
    const [gdidText, setGdidText] = useState('');
    const [error, setError] = useState('');
    const [askDelete, setAskDelete] = useState(false);
    const [deleting, setDeleting] = useState(false);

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
    }, []);

    // 다른 PC가 지역을 바꾸면 목록만 새로 읽는다 (고치던 내용은 건드리지 않는다)
    useEffect(() => EventsOn('regions:changed', () => {
        ListRegions().then((list) => setRegions((list ?? []).map(asDraft))).catch(() => {});
    }), []);

    const countIn = (name: string) => profiles.filter((p) => p.group === name).length;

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
            setGdidText('');
            setAskDelete(false);
            await reload();
        } catch (e) {
            setError(String(e));
            if (String(e).includes('다른 PC')) reload();
        }
        setDeleting(false);
    };

    const w = draft.warm || emptyWarm();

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
                    {draft.id && <button type="button" className="act danger" onClick={() => setAskDelete(true)}>삭제</button>}
                </header>

                <div className="regions-panel">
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
                    <label className="check">
                        <input type="checkbox" checked={!!w.images}
                               onChange={(e) => setDraft({...draft, warm: {...w, images: e.target.checked}})}/>
                        이미지·영상·폰트·CSS 받기 <span className="hint">끄면 프록시 절약 · 기본 끔</span>
                    </label>
                </div>

                {error && <p className="error" role="alert">{error}</p>}
                <p className="hint">프로필 폼의 지역을 이 이름과 같게 고르면 대상이 됩니다. 봇 시작은 프로필 화면에서 실행합니다.</p>
            </section>

            <ConfirmModal open={askDelete} title="지역 삭제"
                          message={`「${draft.name || '이 지역'}」을 삭제할까요?`}
                          confirmLabel="삭제" danger busy={deleting}
                          onConfirm={remove}
                          onCancel={() => { if (!deleting) setAskDelete(false); }}/>
        </div>
    );
}
