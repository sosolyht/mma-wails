export function clockTime(seconds: number) {
    if (!seconds) return '';
    return new Date(seconds * 1000).toLocaleTimeString('ko-KR', {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
}

export const dateText = (date: string | number) => new Date(date).toLocaleDateString('ko-KR');

export const capitalize = (text: string) => text[0].toUpperCase() + text.slice(1);

// 겹치지 않는 복사본 이름: "이름 복사본", "이름 복사본 2", ...
export function copyName(name: string, taken: string[]) {
    const base = `${name} 복사본`;
    let next = base;
    for (let n = 2; taken.includes(next); n++) next = `${base} ${n}`;
    return next;
}
