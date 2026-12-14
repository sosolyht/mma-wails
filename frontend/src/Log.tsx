import {useEffect, useRef} from 'react';
import {main} from '../wailsjs/go/models';

const clock = (ms: number) => new Date(ms).toLocaleTimeString('ko-KR', {hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'});

type Props = {
    entries: main.LogEntry[];
    name: (uuid: string) => string;
    selected: string; // uuid, or '' for every browser
    onAll: () => void;
};

export default function Log({entries, name, selected, onAll}: Props) {
    const list = useRef<HTMLOListElement>(null);
    const atBottom = useRef(true);
    const lines = selected ? entries.filter((e) => e.uuid === selected) : entries;

    // follow new lines, unless the reader scrolled up
    useEffect(() => {
        if (list.current && atBottom.current) list.current.scrollTop = list.current.scrollHeight;
    }, [entries, selected]);

    return (
        <section className="logbox">
            <header>
                <h1>로그</h1>
                <span className="segmented" role="group" aria-label="로그 범위">
                    <button aria-pressed={!selected} onClick={onAll}>전체</button>
                    {selected && <button aria-pressed={true} onClick={onAll} title="전체 로그로">{name(selected)} ✕</button>}
                </span>
            </header>
            <ol ref={list} onScroll={(e) => {
                const el = e.currentTarget;
                atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            }}>
                {lines.map((e, i) => (
                    <li key={`${e.time}-${i}`}>
                        <time>{clock(e.time)}</time>
                        {!selected && <span className="who">{e.uuid ? name(e.uuid) : '나르'}</span>}
                        <span className={e.message.includes('실패') ? 'what bad' : 'what'}>{e.message}</span>
                    </li>
                ))}
            </ol>
            {!lines.length && <p className="empty">아직 기록이 없습니다</p>}
        </section>
    );
}
