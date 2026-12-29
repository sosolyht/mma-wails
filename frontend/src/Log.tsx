import {ReactNode, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {LOG_PANEL} from './config';
import {formatLog, LogLevel} from './logFormat';
import {main} from '../wailsjs/go/models';

const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
const clock = (ms: number) => {
    const d = new Date(ms);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

const LEVELS: Record<LogLevel, string> = {info: '정보', good: '성공', warn: '주의', bad: '오류'};

type Props = {
    entries: main.LogEntry[];
    name: (uuid: string) => string;
    selected: string;
    active: boolean;
    children?: ReactNode;
};

export default function Log({entries, name, selected, active, children}: Props) {
    const list = useRef<HTMLOListElement>(null);
    const atBottom = useRef(true);
    const [mine, setMine] = useState(false);
    const [errors, setErrors] = useState(false);
    const only = mine && selected;
    const all = useMemo(() => entries.map((e) => ({e, ...formatLog(e.message, e.error)})), [entries]);
    const lines = all.filter((l) => (!only || l.e.uuid === selected) && (!errors || l.level === 'bad' || l.level === 'warn'));
    const shown = lines.length > LOG_PANEL ? lines.slice(-LOG_PANEL) : lines;

    useLayoutEffect(() => {
        if (active) atBottom.current = true;
    }, [active, only, errors]);

    useLayoutEffect(() => {
        if (active && list.current && atBottom.current) list.current.scrollTop = list.current.scrollHeight;
    }, [entries, only, errors, active]);

    return (
        <section className="sheet log-sheet">
            <header>
                <h1>로그</h1>
                <span className="segmented" role="group" aria-label="로그 범위">
                    <button type="button" aria-pressed={!only} onClick={() => setMine(false)}>전체</button>
                    {selected && (
                        <button type="button" aria-pressed={!!only} onClick={() => setMine(true)}>
                            <span className="cut">{name(selected)}</span>
                        </button>
                    )}
                </span>
                <span className="segmented">
                    <button type="button" aria-pressed={errors} title="주의·오류만 봅니다"
                            onClick={() => setErrors(!errors)}>에러만</button>
                </span>
                {children}
            </header>
            <ol ref={list}
                onScroll={(e) => {
                    const el = e.currentTarget;
                    if (!active || !el.clientHeight) return;
                    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                }}>
                {shown.map(({e, level, stage, text}, i) => (
                    <li key={`${e.time}-${i}`} className={level === 'bad' ? 'err' : level === 'warn' ? 'warn' : undefined}>
                        <time>{clock(e.time)}</time>
                        <span className={`tag lv-${level}`}>{LEVELS[level]}</span>
                        {!only && <span className="who">{e.uuid ? name(e.uuid) : '병무청'}</span>}
                        <span className="stage">{stage}</span>
                        <span className="msg">{text}</span>
                    </li>
                ))}
                {!shown.length && <li className="empty">{errors ? '에러가 없습니다' : '아직 기록이 없습니다'}</li>}
            </ol>
        </section>
    );
}
