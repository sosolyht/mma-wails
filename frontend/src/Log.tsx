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

export default function Log({entries, name, selected, children}: Props) {
    const list = useRef<HTMLOListElement>(null);
    const atBottom = useRef(true);
    const [mine, setMine] = useState(false);
    const [errors, setErrors] = useState(false);
    const only = mine && selected;
    const lines = entries.filter((e) => (!only || e.uuid === selected) && (!errors || e.error));
    const shown = lines.length > LOG_PANEL ? lines.slice(-LOG_PANEL) : lines;

    useEffect(() => {
        if (list.current && atBottom.current) list.current.scrollTop = list.current.scrollHeight;
    }, [entries, only, errors]);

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
                    <button type="button" aria-pressed={errors} title="실패한 것만 봅니다"
                            onClick={() => setErrors(!errors)}>에러만</button>
                </span>
                {children}
            </header>
            <ol ref={list}
                onScroll={(e) => {
                    const el = e.currentTarget;
                    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                }}>
                {shown.map((e, i) => {
                    const kind = tag(e);
                    return (
                        <li key={`${e.time}-${i}`} className={kind === 'ERROR' ? 'err' : undefined}>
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
        </section>
    );
}
