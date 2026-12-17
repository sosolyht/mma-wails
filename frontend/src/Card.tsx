import {main} from '../wailsjs/go/models';
import Flag from './Flag';
import Icon from './Icon';
import {clockTime} from './format';
import {proxyName} from './managed';

// 마지막으로 확인한 접속 위치(국기, IP)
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

export default function Card({p, open, busy, checking, locked, selected, onSelect, onOpen, onToggle}: {
    p: main.Profile, open: boolean, busy: boolean, checking: boolean, locked: boolean,
    selected: boolean, onSelect: (on: boolean) => void,
    onOpen: () => void, onToggle: () => void,
}) {
    const what = busy ? (p.running ? '정지 중' : '시작 중') : p.running ? '정지' : '시작';
    return (
        <li className="card" tabIndex={0} aria-current={open || undefined} onClick={onOpen}
            onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && onOpen()}>
            <label className="card-check" onClick={(e) => e.stopPropagation()}>
                <input type="checkbox" checked={selected} disabled={locked}
                       aria-label={`${p.name} 선택`}
                       onChange={(e) => onSelect(e.target.checked)}/>
            </label>
            <span className="card-device" title={p.device === 'android' ? '안드로이드' : 'Windows'}>
                <Icon name={p.device === 'android' ? 'phone' : 'desktop'}/>
            </span>
            <span className="card-body">
                <span className="card-name" title={p.note ? `${p.name} · ${p.note}` : p.name}>{p.name}</span>
                <Exit p={p} checking={checking}/>
                {(p.group || p.running) && (
                    <span className="pills">
                        {p.group && <span className="pill region" title="지역">{p.group}</span>}
                        {p.running && (
                            <span className={p.paused ? 'pill wait' : 'pill live'}>
                                {p.paused ? '일시정지' : `켜짐 ${clockTime(p.startTime)}`}
                            </span>
                        )}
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
