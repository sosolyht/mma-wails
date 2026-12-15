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
type ProfileLite = {group?: string};

type WarmProgress = {
    index: number, total: number, profile: string, phase: string,
    seconds: number, visits: number, message: string,
};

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
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState<WarmProgress>();
    const [concurrency, setConcurrency] = useState(2);

    const asDraft = (r: main.Region | RegionDraft): RegionDraft => ({
        id: r.id || '',
        name: r.name || '',
        keywords: r.keywords || [],
        targetGdids: r.targetGdids || [],
        warm: {...emptyWarm(), ...(r.warm || {})},
        updatedAt: r.updatedAt || '',
    });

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
        return EventsOn('warm:progress', (p: WarmProgress) => setProgress(p));
    }, []);

    const open = (r: RegionDraft) => {
        setSel(r.id);
        setDraft(asDraft(r));
        setKwText((r.keywords || []).join('\n'));
        setGdidText((r.targetGdids || []).join('\n'));
        setError('');
    };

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
        }
    };

    const remove = async () => {
        if (!draft.id) return;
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

    const warm = async () => {
        if (!draft.id) return;
        setBusy(true);
        setError('');
        setProgress({index: 0, total: countIn(draft.name), profile: '', phase: 'queued', seconds: 0, visits: 0, message: ''});
        try {
            await StartWarmup(draft.id, []);
        } catch (e) {
            setError(String(e));
            setBusy(false);
            setProgress(undefined);
        }
    };

    useEffect(() => {
        if (!progress) return;
        // per-profile emits also use phase "done"; only the final event has an empty profile
        if ((progress.phase === 'done' || progress.phase === 'stopped') && !progress.profile) {
            setBusy(false);
        }
    }, [progress]);

    const w = draft.warm || emptyWarm();

    return (
        <div className="regions">
            <aside className="regions-list">
                <header>
                    <h1>지역</h1>
                    <button type="button" className="act start" onClick={() => {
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
                    {draft.id && <button type="button" className="act" onClick={remove}>삭제</button>}
                </header>

                <label>이름
                    <input value={draft.name} onChange={(e) => setDraft({...draft, name: e.target.value})}/>
                </label>
                <label>키워드 <span className="hint">한 줄에 하나</span>
                    <textarea rows={8} value={kwText} onChange={(e) => setKwText(e.target.value)}/>
                </label>
                <label>목표 gdid <span className="hint">한 줄에 하나</span>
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

                <div className="regions-row">
                    <label>동시 실행
                        <input type="number" min={1} max={10} value={concurrency}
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
                    {draft.id && !busy && (
                        <button type="button" className="act start"
                                disabled={!countIn(draft.name)}
                                onClick={warm}>
                            쿠키 쌓기 {countIn(draft.name)}개
                        </button>
                    )}
                    {busy && (
                        <button type="button" className="act" onClick={() => StopWarmup()}>중지</button>
                    )}
                </div>

                {progress && (
                    <p className="hint" role="status">
                        {progress.phase === 'done' ? '끝' : progress.phase === 'stopped' ? '중지됨' : '진행 중'}
                        {progress.total > 0 && ` · ${progress.index}/${progress.total}`}
                        {progress.profile && ` · ${progress.profile}`}
                        {progress.phase && progress.phase !== 'done' && ` · ${progress.phase}`}
                        {progress.message && ` · ${progress.message}`}
                    </p>
                )}
                {error && <p className="error" role="alert">{error}</p>}
                <p className="hint">프로필 폼의 지역을 이 이름과 같게 고르면 쿠키 쌓기 대상이 됩니다.</p>
            </section>
        </div>
    );
}
