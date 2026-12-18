// 실행: node --experimental-strip-types scripts/repeatFormat.check.ts  (테스트 프레임워크 없음)
import assert from 'node:assert/strict';
import {approxMin, cycleSegments, hhmm, overallPercent, minutesLeft, repeatLines, shouldApplyRead, type RepeatStatus} from '../src/repeatFormat.ts';

const at = (h: number, m: number) => new Date(2026, 11, 18, h, m).getTime();
const base: RepeatStatus = {
    phase: 'running', label: '전체실행', repeat: true, cycle: 3, cycles: 10,
    cycleTotal: 68, cycleDone: 41, cycleRunning: 12,
    cycleEndsAt: at(14, 32), nextCycleAt: at(15, 35), allEndsAt: at(23, 10), updatePending: false,
};
const now = at(14, 26);

assert.equal(hhmm(at(9, 5)), '09:05');
assert.equal(minutesLeft(at(14, 31), at(14, 26)), 5);
assert.equal(minutesLeft(at(14, 0), at(14, 26)), 0);
assert.equal(approxMin(0), '약 1분');
assert.equal(approxMin(6), '약 6분');
assert.equal(approxMin(125), '약 2시간 5분');

assert.deepEqual(repeatLines(base, now), [
    '반복 · 전체실행 · 사이클 3/10 실행 중 · 이번 68개',
    '진행 41/68 · 실행 중 12 · 남은 시간 약 6분 (14:32 종료 예상)',
    '다음: 휴식 약 63분 → 사이클 4 (15:35 시작 예상)'.replace('약 63분', '약 1시간 3분'),
    '전체 종료 예상: 23:10 (약 8시간 44분 뒤)',
]);
// 무한: 전체 종료 줄 없음, 사이클 3 (무한)
const inf = repeatLines({...base, cycles: 0}, now);
assert.equal(inf[0], '반복 · 전체실행 · 사이클 3 (무한) 실행 중 · 이번 68개');
assert.equal(inf.length, 3);
// 0 이면 그 줄 없음
assert.equal(repeatLines({...base, nextCycleAt: 0, allEndsAt: 0}, now).length, 2);
assert.ok(!repeatLines({...base, cycleEndsAt: 0}, now)[1].includes('남은 시간'));
// 휴식
assert.deepEqual(repeatLines({...base, phase: 'resting', nextCycleAt: at(15, 35) , allEndsAt: 0}, at(14, 53)).slice(1),
    ['휴식 중 · 42분 남음 (다음 사이클 15:35)']);
// 업데이트 대기, 시작/이어가기
assert.equal(repeatLines({...base, updatePending: true}, now).at(-1), '업데이트 대기 중 → 휴식 들어가면 설치');
assert.equal(repeatLines({...base, updatePending: true, updateVersion: '1.0.14'}, now).at(-1), '업데이트 대기 중 1.0.14 → 휴식 들어가면 설치');
assert.deepEqual(repeatLines({...base, phase: 'updating', updatePending: true, updateVersion: '1.0.14'}, now), ['업데이트 설치 중 1.0.14 · 다시 켜지면 이어서 돕니다']);
assert.deepEqual(repeatLines({...base, phase: 'starting'}, now), ['시작하는 중…']);
assert.deepEqual(repeatLines({...base, phase: 'resuming', cycle: 0}, now), ['이어가기 대기 중…']);
assert.ok(shouldApplyRead(3, 3));
assert.ok(!shouldApplyRead(3, 4));
console.log('repeatFormat OK');

// 사이클 칸·전체 진행률
assert.deepEqual(cycleSegments({phase: 'running', cycle: 3, cycles: 5}), ['done', 'done', 'current', 'todo', 'todo']);
assert.deepEqual(cycleSegments({phase: 'resting', cycle: 3, cycles: 5}), ['done', 'done', 'done', 'todo', 'todo']);
assert.deepEqual(cycleSegments({phase: 'running', cycle: 1, cycles: 0}), []);
assert.deepEqual(cycleSegments({phase: 'running', cycle: 1, cycles: 25}), []);
assert.equal(overallPercent({phase: 'running', cycle: 3, cycles: 10, cycleDone: 34, cycleTotal: 68}), 25);
assert.equal(overallPercent({phase: 'resting', cycle: 3, cycles: 10, cycleDone: 68, cycleTotal: 68}), 30);
assert.equal(overallPercent({phase: 'running', cycle: 3, cycles: 0, cycleDone: 1, cycleTotal: 2}), 0);
console.log('repeatFormat ok');
