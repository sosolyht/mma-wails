import {ReactNode, useEffect, useRef, useState} from 'react';
import {LOG_PANEL} from './config';
import {main} from '../wailsjs/go/models';

const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
const clock = (ms: number) => {
    const d = new Date(ms);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

function tag(e: main.LogEntry): 'SUCCESS' | 'INFO' | 'ERROR' {
    if (e.error) return 'ERROR';
    if (e.message === '켜짐') return 'SUCCESS';
    return 'INFO';
}

type Props = {
    entries: main.LogEntry[];
    name: (uuid: string) => string;
    selected: string;
    children?: ReactNode;
};

const LOG_OPEN_KEY = 'mma.log.open';

export default function Log({entries, name, selected, children}: Props) {
    const list = useRef<HTMLOListElement>(null);
    const box = useRef<HTMLElement>(null);
    const atBottom = useRef(true);
    const [open, setOpen] = useState(() => {
        try { return localStorage.getItem(LOG_OPEN_KEY) === '1'; } catch { return false; }
    });
    const [big, setBig] = useState(false);
    const [mine, setMine] = useState(false);
    const [errors, setErrors] = useState(false);
    const only = mine && selected;
    const lines = entries.filter((e) => (!only || e.uuid === selected) && (!errors || e.error));
    const shown = lines.length > LOG_PANEL ? lines.slice(-LOG_PANEL) : lines;

    useEffect(() => {
        try { localStorage.setItem(LOG_OPEN_KEY, open ? '1' : '0'); } catch { /* */ }
    }, [open]);

    useEffect(() => {
        if (open && list.current && atBottom.current) list.current.scrollTop = list.current.scrollHeight;
    }, [entries, only, errors, open, big]);

    // Esc: 큰 로그 → 작게 → 접기. 바깥 클릭 시 큰 로그만 닫기.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            if (big) setBig(false);
            else if (open) setOpen(false);
        };
        const onDown = (e: MouseEvent) => {
            if (!big || !open) return;
            const el = box.current;
            if (el && !el.contains(e.target as Node)) setBig(false);
        };
        window.addEventListener('keydown', onKey);
        window.addEventListener('mousedown', onDown);
        return () => {
            window.removeEventListener('keydown', onKey);
            window.removeEventListener('mousedown', onDown);
        };
    }, [big, open]);

    const toggleBig = () => {
        if (!open) {
            setOpen(true);
            setBig(true);
            return;
        }
        setBig((v) => !v);
    };

    return (
        <section ref={box} className={`logbox${open ? '' : ' closed'}${big && open ? ' big' : ''}`}>
            <header>
                <button type="button" className="log-title" onClick={toggleBig}
                        title={big ? '작게 보기 (Esc)' : '크게 보기'}>
                    시스템 로그
                </button>
                <span className="segmented" role="group" aria-label="로그 범위">
                    <button type="button" aria-pressed={!only} onClick={() => setMine(false)}>전체</button>
                    {selected && (
                        <button type="button" aria-pressed={!!only} onClick={() => setMine(true)}>
                            <span className="cut">{name(selected)}</span>
                        </button>
                    )}
                </span>
                <span className="segmented">
                    <button type="button" aria-pressed={errors} title="실패한 것만 봅니다" onClick={() => setErrors(!errors)}>에러만</button>
                </span>
                {children}
                <button type="button" className="log-toggle" aria-expanded={open}
                        aria-label={open ? '로그 접기' : '로그 펼치기'}
                        onClick={() => { setBig(false); setOpen((v) => !v); }}>
                    {open ? '▾' : '▴'}
                </button>
            </header>
            {open && (
                <ol ref={list}
                    onScroll={(e) => {
                        const el = e.currentTarget;
                        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                    }}>
                    {shown.map((e, i) => {
                        const kind = tag(e);
                        return (
                            <li key={`${e.time}-${i}`}>
                                <time>{clock(e.time)}</time>
                                <span className={`tag ${kind === 'ERROR' ? 'bad' : kind === 'SUCCESS' ? 'good' : 'info'}`}>[{kind}]</span>
                                <span className="msg">
                                    {!only && <><span className="who">{e.uuid ? name(e.uuid) : '병무청'}</span>{' '}</>}
                                    {e.message}
                                </span>
                            </li>
                        );
                    })}
                    {!shown.length && <li className="empty">{errors ? '에러가 없습니다' : '아직 기록이 없습니다'}</li>}
                </ol>
            )}
        </section>
    );
}
