import {useEffect, useRef, useState} from 'react';
import {QuickCreate as Create, Regions, StopQuickCreate} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import {main} from '../wailsjs/go/models';
import Icon from './Icon';

const LIMIT = 20; // of one kind at once, as in quick.go
const KEY = 'quick-create';

type Plan = {windows: number, android: number, ld: number, proxy: boolean, region: string};
const clamp = (n: unknown) => Math.min(LIMIT, Math.max(0, Math.floor(Number(n)) || 0));

// the last plan used, offered again
function lastPlan(): Plan {
    try {
        const p = JSON.parse(localStorage.getItem(KEY) ?? '');
        return {windows: clamp(p.windows), android: clamp(p.android), ld: clamp(p.ld), proxy: p.proxy === true, region: typeof p.region === 'string' ? p.region : ''};
    } catch {
        return {windows: 1, android: 0, ld: 0, proxy: false, region: ''};
    }
}

function Stepper({icon, label, value, onChange}: {icon: 'desktop' | 'phone' | 'tablet', label: string, value: number, onChange: (n: number) => void}) {
    return (
        <div className="stepper">
            <Icon name={icon}/>
            <span>{label}</span>
            <button type="button" aria-label={`${label} 하나 빼기`} disabled={value <= 0} onClick={() => onChange(value - 1)}>−</button>
            <input inputMode="numeric" aria-label={`${label} 개수`} value={value}
                   onFocus={(e) => e.target.select()} onChange={(e) => onChange(clamp(e.target.value.replace(/\D/g, '')))}/>
            <button type="button" aria-label={`${label} 하나 더하기`} disabled={value >= LIMIT} onClick={() => onChange(value + 1)}>+</button>
        </div>
    );
}

// 빠른 생성: how many of each kind, then made one after another.
export default function QuickCreate({profiles, proxies, disabled, onStep, onDone}: {
    profiles: main.Profile[],
    proxies: string[],
    disabled: boolean,
    onStep: () => void, // one more was made
    onDone: (result: main.QuickResult) => void,
}) {
    const [open, setOpen] = useState(false);
    const [plan, setPlan] = useState<Plan>(lastPlan);
    const [progress, setProgress] = useState<{done: number, total: number}>();
    const [stopping, setStopping] = useState(false);
    const [regionNames, setRegionNames] = useState<string[]>([]);
    const box = useRef<HTMLDivElement>(null);
    const button = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!open) return;
        Regions().then((list) => setRegionNames((list ?? []).map((r) => r.name))).catch(() => {});
        const outside = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
        const escape = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            setOpen(false);
            button.current?.focus();
        };
        document.addEventListener('mousedown', outside);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('mousedown', outside);
            document.removeEventListener('keydown', escape);
        };
    }, [open]);

    // 같은 줄이 여러 번 있으면 줄 수만큼 쓸 수 있다 (Go의 freeProxies와 같은 계산)
    const used = new Map<string, number>();
    for (const p of profiles) {
        for (const label of p.nextProxy !== p.proxy ? [p.proxy, p.nextProxy] : [p.proxy]) {
            used.set(label, (used.get(label) ?? 0) + 1);
        }
    }
    const free = proxies.filter((p) => {
        const n = used.get(p) ?? 0;
        if (n > 0) used.set(p, n - 1);
        return n === 0;
    }).length;
    const anti = plan.windows + plan.android;
    const total = anti + plan.ld;
    const withProxy = plan.proxy && proxies.length > 0;
    const short = withProxy ? Math.max(0, anti - free) : 0;

    const create = async () => {
        if (!total || short) return;
        try {
            localStorage.setItem(KEY, JSON.stringify(plan));
        } catch { /* the counts are just not remembered */ }
        setOpen(false);
        setStopping(false);
        setProgress({done: 0, total});
        const off = EventsOn('quick:progress', (p: {done: number, total: number}) => {
            setProgress(p);
            onStep();
        });
        try {
            onDone(await Create(main.QuickPlan.createFrom({...plan, proxy: withProxy})));
        } catch (e) {
            onDone(main.QuickResult.createFrom({names: [], error: String(e)}));
        }
        off();
        setProgress(undefined);
    };

    if (progress) {
        return (
            <button className="primary soft grow" disabled={stopping} title="지금 만드는 것까지만 만들고 멈춥니다" onClick={() => {
                setStopping(true);
                StopQuickCreate();
            }}>{progress.done}/{progress.total} {stopping ? '멈추는 중' : '· 중지'}</button>
        );
    }
    return (
        <div className="quick grow" ref={box}>
            <button ref={button} className="primary soft" disabled={disabled} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
                <Icon name="bolt"/>빠른 생성
            </button>
            {open && (
                <form className="quick-box" role="dialog" aria-label="빠른 생성" onSubmit={(e) => {
                    e.preventDefault();
                    create();
                }}>
                    <Stepper icon="desktop" label="윈도우" value={plan.windows} onChange={(windows) => setPlan({...plan, windows})}/>
                    <Stepper icon="phone" label="안드로이드" value={plan.android} onChange={(android) => setPlan({...plan, android})}/>
                    <Stepper icon="tablet" label="LDPlayer" value={plan.ld} onChange={(ld) => setPlan({...plan, ld})}/>
                    <label className="quick-region">
                        <span>그룹</span>
                        <select value={plan.region} onChange={(e) => setPlan({...plan, region: e.target.value})}>
                            <option value="">그룹 없음</option>
                            {plan.region && !regionNames.includes(plan.region) && <option value={plan.region}>{plan.region}</option>}
                            {regionNames.map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                    </label>
                    <label className="check">
                        <input type="checkbox" checked={withProxy} disabled={!proxies.length} onChange={(e) => setPlan({...plan, proxy: e.target.checked})}/>
                        <span>안 쓰는 프록시 자동 배정
                            <small className={short ? 'bad' : undefined}>
                                {!proxies.length ? '저장된 프록시가 없습니다' : short ? `${short}개 모자랍니다 · 남은 프록시 ${free}개` : `남은 프록시 ${free.toLocaleString('ko-KR')}개, 겹치지 않음`}
                            </small>
                        </span>
                    </label>
                    <button type="submit" className="primary" autoFocus disabled={!total || short > 0}>{total ? `${total}개 만들기` : '개수를 정해 주세요'}</button>
                </form>
            )}
        </div>
    );
}
