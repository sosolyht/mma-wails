export type LogLevel = 'info' | 'good' | 'warn' | 'bad';

export type LogLine = {level: LogLevel; stage: string; text: string};

const STAGES = new Set(['시작', '성격', '둘러보기', '검색', '목록', '탐색', '방문', '연결', '사용량', '정리', '종료']);

const PREFIXES: [RegExp, string][] = [
    [/^(Antibrow )?프록시|^원래 프록시|^쓴 프록시|^워밍 후 IP/, '프록시'],
    [/^테더링|^연결 방식/, '테더링'],
    [/^쿠키 쌓기|^전체 시작|^동시 실행/, '작업'],
    [/^반복/, '반복'],
    [/^서버|^다시 연결됨/, '서버'],
    [/^업데이트/, '업데이트'],
    [/^원격 명령/, '원격'],
    [/^사용량/, '사용량'],
    [/^Antibrow|^브리지/, '브라우저'],
    [/^(시작|정지|생성|빠른 생성|삭제|이름 변경|일시정지|다시 시작|복제|내보내기|가져오기|설정 저장)( |$|\()/, '브라우저'],
];

const WARN = /실패|못 찾|찾지 못|빈 목록|없음|중단|오류|건너뜀|못했습니다|없이 진행/;
const GOOD = /발견|완료|켜짐|다시 연결됨/;

export function formatLog(message: string, error?: boolean): LogLine {
    const cut = message.indexOf(' · ');
    const head = cut > 0 ? message.slice(0, cut) : '';
    let stage: string;
    let text: string;
    if (STAGES.has(head)) {
        stage = head;
        text = message.slice(cut + 3);
    } else if (/^(켜짐|꺼짐)/.test(message)) {
        stage = '브라우저';
        text = message;
    } else {
        const hit = PREFIXES.find(([re]) => re.test(message));
        stage = hit ? hit[1] : '앱';
        text = message.replace(': ', ' · ');
        if (hit && text.startsWith(stage + ' ')) text = text.slice(stage.length + 1);
        if (hit && text.startsWith(stage + ' · ')) text = text.slice(stage.length + 3);
    }

    let level: LogLevel = 'info';
    if (error) level = 'bad';
    else if (stage === '성격') level = 'info';
    else if (stage === '탐색' && /확인 · /.test(text)) level = 'info';
    else if (stage === '종료' && /목표 진입 0\//.test(text)) level = 'warn';
    else if (WARN.test(text.replace(/실패 0(개)?/g, ''))) level = 'warn';
    else if (GOOD.test(text)) level = 'good';
    return {level, stage, text};
}
