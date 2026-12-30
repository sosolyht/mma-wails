import {useEffect, useRef, useState} from 'react';
import {main} from '../wailsjs/go/models';
import Flag from './Flag';
import Icon from './Icon';
import {clockTime} from './format';
import {proxyName} from './managed';

const MENU_HEIGHT = 90; // 시작 메뉴 두 줄과 여백

function Exit({p}: {p: main.Profile}) {
    if (p.linkMode === 'tether') {
        const ip = p.check?.ip;
        return <span className="exit-line">{ip ? <>테더링 · <span className="mono">{ip}</span></> : '테더링 · 대기'}</span>;
    }
    if (!p.proxy) return <span className="exit-line">직접 연결</span>;
    const c = p.check;
    const via = proxyName(p.proxy);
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

export default function Card({p, open, busy, locked, selected, onSelect, onOpen, onBrowser, onBot, onStop}: {
    p: main.Profile, open: boolean, busy: boolean, locked: boolean,
    selected: boolean, onSelect: (on: boolean) => void,
    onOpen: () => void, onBrowser: () => void, onBot: () => void, onStop: () => void,
}) {
    const [menu, setMenu] = useState(false);
    const [up, setUp] = useState(false); // 아래에 자리가 없으면 메뉴를 위로 연다
    const wrap = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!menu) return;
        const close = (e: MouseEvent) => {
            if (!wrap.current?.contains(e.target as Node)) setMenu(false);
        };
        const escape = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(false);
        window.addEventListener('mousedown', close);
        window.addEventListener('keydown', escape);
        return () => {
            window.removeEventListener('mousedown', close);
            window.removeEventListener('keydown', escape);
        };
    }, [menu]);

    const toggleMenu = () => {
        const button = wrap.current?.getBoundingClientRect();
        const list = wrap.current?.closest('.cards')?.getBoundingClientRect();
        setUp(!!button && !!list && list.bottom - button.bottom < MENU_HEIGHT);
        setMenu((v) => !v);
    };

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
                <span className="card-title">
                    <span className="card-name" title={p.note ? `${p.name} · ${p.note}` : p.name}>{p.name}</span>
                    {p.group && <span className="pill region" title="그룹">{p.group}</span>}
                </span>
                <Exit p={p}/>
                {p.running && (
                    <span className="pills">
                        <span className={p.paused ? 'pill wait' : 'pill live'}>
                            {p.paused ? '일시정지' : `켜짐 ${clockTime(p.startTime)}`}
                        </span>
                    </span>
                )}
            </span>
            <div className="card-start" ref={wrap} onClick={(e) => e.stopPropagation()}>
                {p.running ? (
                    <button className="power on" disabled={busy || locked} title={what} aria-label={`${p.name} ${what}`}
                            aria-busy={busy} onClick={onStop}>
                        <Icon name="stop"/>
                    </button>
                ) : (
                    <>
                        <button className="power" disabled={busy || locked} title={what} aria-label={`${p.name} ${what}`}
                                aria-busy={busy} aria-expanded={menu} aria-haspopup="menu"
                                onClick={toggleMenu}>
                            <Icon name="play"/>
                        </button>
                        {menu && (
                            <div className={up ? 'start-menu up' : 'start-menu'} role="menu">
                                <button type="button" role="menuitem" disabled={busy || locked}
                                        onClick={() => { setMenu(false); onBrowser(); }}>브라우저 열기</button>
                                <button type="button" role="menuitem" disabled={busy || locked || !p.group}
                                        title={!p.group ? '그룹을 먼저 지정해 주세요' : undefined}
                                        onClick={() => { setMenu(false); onBot(); }}>봇 시작</button>
                            </div>
                        )}
                    </>
                )}
            </div>
        </li>
    );
}
