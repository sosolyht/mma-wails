import {ReactNode, useEffect, useRef, useState} from 'react';
import {main} from '../wailsjs/go/models';

const clock = (ms: number) => new Date(ms).toLocaleTimeString('ko-KR', {hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'});

type Props = {
    entries: main.LogEntry[];
    name: (uuid: string) => string;
    selected: string; // 열려 있는 프로필, 없으면 ''
    children?: ReactNode; // 제목 오른쪽에 들어갈 내용
};

export default function Log({entries, name, selected, children}: Props) {
    const list = useRef<HTMLOListElement>(null);
    const atBottom = useRef(true);
    const [mine, setMine] = useState(false);
    const [errors, setErrors] = useState(false);
    const only = mine && selected;
    const lines = entries.filter((e) => (!only || e.uuid === selected) && (!errors || e.error));

    // 위로 올려 보고 있을 때는 자동으로 내리지 않는다
    useEffect(() => {
        if (list.current && atBottom.current) list.current.scrollTop = list.current.scrollHeight;
    }, [entries, only, errors]);

    return (
        <section className="logbox">
            <header>
                <h1>로그</h1>
                <span className="segmented" role="group" aria-label="로그 범위">
                    <button aria-pressed={!only} onClick={() => setMine(false)}>전체</button>
                    {selected && <button aria-pressed={!!only} onClick={() => setMine(true)}><span className="cut">{name(selected)}</span></button>}
                </span>
                <span className="segmented">
                    <button aria-pressed={errors} title="실패한 것만 봅니다" onClick={() => setErrors(!errors)}>에러만</button>
                </span>
                {children}
            </header>
            <ol ref={list} onScroll={(e) => {
                const el = e.currentTarget;
                atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            }}>
                {lines.map((e, i) => (
                    <li key={`${e.time}-${i}`}>
                        <time>[{clock(e.time)}]</time>{' '}
                        {!only && <><span className="who">{e.uuid ? name(e.uuid) : '병무청'}</span>{' > '}</>}
                        <span className={e.error ? 'bad' : e.message === '켜짐' ? 'good' : undefined}>{e.message}</span>
                    </li>
                ))}
                {!lines.length && <li className="empty">{errors ? '에러가 없습니다' : '아직 기록이 없습니다'}</li>}
                <li className="prompt" aria-hidden="true">&gt;</li>
            </ol>
        </section>
    );
}
