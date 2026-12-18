// 반복 화면의 시각·남은 시간 문장. 전부 순수 함수 (now 를 인자로 받는다).
// 시각은 Unix 밀리초, 0 은 "모름".

export type RepeatStatus = {
    phase: string, label: string, repeat: boolean,
    cycle: number, cycles: number,
    cycleTotal: number, cycleDone: number, cycleRunning: number,
    cycleEndsAt: number, nextCycleAt: number, allEndsAt: number,
    updatePending: boolean, updateVersion?: string, repeatError?: string,
};

const pad = (n: number) => String(n).padStart(2, '0');

// HH:mm (24시간, 로컬)
export function hhmm(ms: number): string {
    const d = new Date(ms);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 지금부터 ms 까지 남은 분 (올림, 지났으면 0)
export function minutesLeft(ms: number, now: number): number {
    return Math.max(0, Math.ceil((ms - now) / 60000));
}

// "약 6분", 60분 넘으면 "약 2시간 5분"
export function approxMin(min: number): string {
    const m = Math.max(1, Math.round(min));
    if (m < 60) return `약 ${m}분`;
    const h = Math.floor(m / 60);
    const r = m % 60;
    return r ? `약 ${h}시간 ${r}분` : `약 ${h}시간`;
}

// 반복이 화면에 보여야 하는 상태인가 (시작·이어가기 대기 포함)
export function repeatActive(w: RepeatStatus | null): boolean {
    return !!w && w.phase !== 'idle' && (w.repeat || w.phase === 'starting' || w.phase === 'resuming');
}

export function cycleText(w: Pick<RepeatStatus, 'cycle' | 'cycles'>): string {
    return w.cycles > 0 ? `${w.cycle}/${w.cycles}` : `${w.cycle} (무한)`;
}

// 진행 영역에 한 줄씩 보일 문장들. 시간이 0 인 줄은 만들지 않는다.
export function repeatLines(w: RepeatStatus, now: number): string[] {
    if (w.phase === 'starting') return ['시작하는 중…'];
    if (w.phase === 'updating') return [`업데이트 설치 중${w.updateVersion ? ' ' + w.updateVersion : ''} · 다시 켜지면 이어서 돕니다`];
    if (w.phase === 'resuming') return [w.cycle > 0 ? `이어가기 대기 중… (사이클 ${cycleText(w)})` : '이어가기 대기 중…'];
    const head = ['반복', w.label].filter(Boolean);
    const lines: string[] = [];
    if (w.phase === 'resting') {
        lines.push([...head, `사이클 ${cycleText(w)} 휴식 중`].join(' · '));
        if (w.nextCycleAt) {
            lines.push(`휴식 중 · ${minutesLeft(w.nextCycleAt, now)}분 남음 (다음 사이클 ${hhmm(w.nextCycleAt)})`);
        } else {
            lines.push('휴식 중');
        }
    } else {
        const picked = w.cycleTotal > 0 ? ` · 이번 ${w.cycleTotal}개` : '';
        lines.push([...head, `사이클 ${cycleText(w)} 실행 중${picked}`].join(' · '));
        let prog = `진행 ${w.cycleDone}/${w.cycleTotal} · 실행 중 ${w.cycleRunning}`;
        if (w.cycleEndsAt) {
            prog += ` · 남은 시간 ${approxMin(Math.ceil((w.cycleEndsAt - now) / 60000))} (${hhmm(w.cycleEndsAt)} 종료 예상)`;
        }
        lines.push(prog);
        if (w.nextCycleAt) {
            const rest = w.cycleEndsAt ? `휴식 ${approxMin((w.nextCycleAt - w.cycleEndsAt) / 60000)} → ` : '';
            lines.push(`다음: ${rest}사이클 ${w.cycle + 1} (${hhmm(w.nextCycleAt)} 시작 예상)`);
        }
    }
    if (w.cycles > 0 && w.allEndsAt) {
        lines.push(`전체 종료 예상: ${hhmm(w.allEndsAt)} (${approxMin(Math.ceil((w.allEndsAt - now) / 60000))} 뒤)`);
    }
    if (w.updatePending) lines.push(`업데이트 대기 중${w.updateVersion ? ' ' + w.updateVersion : ''} → 휴식 들어가면 설치`);
    return lines;
}

// RepeatState() 읽기는 늦게 돌아올 수 있다: 읽기를 시작한 뒤 이벤트가 왔으면(seq 가 바뀌었으면) 낡은 값이라 버린다.
export function shouldApplyRead(seqAtStart: number, seqNow: number): boolean {
    return seqAtStart === seqNow;
}

// 사이클 칸 표시: 끝낸 칸 done, 지금 도는 칸 current, 남은 칸 todo. 무한이거나 24개를 넘으면 칸을 그리지 않는다.
export function cycleSegments(w: Pick<RepeatStatus, 'phase' | 'cycle' | 'cycles'>): Array<'done' | 'current' | 'todo'> {
    if (w.cycles <= 0 || w.cycles > 24) return [];
    const finished = w.phase === 'resting' ? w.cycle : Math.max(0, w.cycle - 1);
    return Array.from({length: w.cycles}, (_, i) =>
        i < finished ? 'done' : (i === finished && w.phase !== 'resting' ? 'current' : 'todo'));
}

// 전체 진행률 (0~100). 무한이면 0.
export function overallPercent(w: Pick<RepeatStatus, 'phase' | 'cycle' | 'cycles' | 'cycleDone' | 'cycleTotal'>): number {
    if (w.cycles <= 0) return 0;
    const finished = w.phase === 'resting' ? w.cycle : Math.max(0, w.cycle - 1);
    const part = w.phase === 'resting' || w.cycleTotal <= 0 ? 0 : Math.min(1, w.cycleDone / w.cycleTotal);
    return Math.min(100, Math.round(((finished + part) / w.cycles) * 100));
}
