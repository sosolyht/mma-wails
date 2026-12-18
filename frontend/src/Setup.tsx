import {ReactNode, useEffect, useRef, useState} from 'react';
import {ApiKeyMasked, CheckSetup, Install, SetApiKey} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';
import {EventsOn} from '../wailsjs/runtime/runtime';
import {SETUP_LOG_LINES} from './config';
import './Setup.css';

const ORDER = ['node', 'antibrow']; // 설치 순서

function Setup({children}: {children: ReactNode}) {
    const [deps, setDeps] = useState<main.Dependency[]>();
    const [done, setDone] = useState(false);
    const [installing, setInstalling] = useState('');
    const [log, setLog] = useState<string[]>([]);
    const [error, setError] = useState('');
    const [keyMasked, setKeyMasked] = useState<string | null>(null);
    const [keyDraft, setKeyDraft] = useState('');
    const logEnd = useRef<HTMLDivElement>(null);
    const autoOnce = useRef(false);

    const finishIfReady = async (next: main.Dependency[]) => {
        if (!next.every((d) => d.installed)) return;
        const m = await ApiKeyMasked().catch(() => '');
        setKeyMasked(m);
        if (m) setDone(true);
    };

    const installMissing = async (current: main.Dependency[]) => {
        setError('');
        let next = current;
        for (const id of ORDER) {
            const d = next.find((x) => x.id === id);
            if (!d || d.installed) continue;
            setInstalling(id);
            try {
                await Install(id);
            } catch (e) {
                setError(`${d.name} 설치 실패: ${e}`);
            }
            next = await CheckSetup();
            setDeps(next);
            if (!next.find((x) => x.id === id)?.installed) break;
        }
        setInstalling('');
        await finishIfReady(next);
        return next;
    };

    useEffect(() => {
        const off = EventsOn('setup:log', (line: string) => setLog((l) => [...l.slice(1 - SETUP_LOG_LINES), line]));
        let cancelled = false;
        CheckSetup().then(async (next) => {
            if (cancelled) return;
            setDeps(next);
            if (next.every((d) => d.installed)) {
                await finishIfReady(next);
                return;
            }
            // 첫 실행·업데이트 후 빠진 패키지(ghost-cursor 등) 자동 설치
            if (!autoOnce.current) {
                autoOnce.current = true;
                await installMissing(next);
            }
        }).catch(() => {
            if (!cancelled) setDone(true);
        });
        return () => {
            cancelled = true;
            off();
        };
    }, []);

    useEffect(() => {
        logEnd.current?.scrollIntoView({block: 'nearest'});
    }, [log]);

    const saveKey = async () => {
        setError('');
        try {
            await SetApiKey(keyDraft.trim());
            setDone(true);
        } catch (e) {
            setError(`API 키 저장 실패: ${e}`);
        }
    };

    if (done) return <>{children}</>;
    if (!deps) return <div className="setup"><p className="hint">설치 상태를 확인하는 중</p></div>;

    if (deps.every((d) => d.installed) && keyMasked !== null && !keyMasked) {
        return (
            <div className="setup">
                <header>
                    <h1>Browser API 키</h1>
                    <button className="act start" disabled={!keyDraft.trim()} onClick={saveKey}>저장</button>
                </header>
                <p className="hint">키는 이 PC의 AppData에만 저장됩니다. 프로그램에는 넣지 않습니다.</p>
                <input
                    type="password"
                    autoComplete="off"
                    aria-label="Browser API 키"
                    value={keyDraft}
                    onChange={(e) => setKeyDraft(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && keyDraft.trim() && saveKey()}
                />
                {error && <p className="error" role="alert">{error}</p>}
            </div>
        );
    }

    return (
        <div className="setup">
            <header>
                <h1>필수 프로그램</h1>
                <button className="act start" disabled={installing !== ''} onClick={() => installMissing(deps)}>
                    {installing ? '설치 중' : '전체 설치'}
                </button>
            </header>

            <ul>
                {deps.map((d) => (
                    <li key={d.id}>
                        <span className={d.installed ? 'dot on' : 'dot off'}/>
                        <strong>{d.name}</strong>
                        <span className="hint">
                            {d.installed ? d.version : installing === d.id ? '설치 중' : '설치되어 있지 않음'}
                        </span>
                    </li>
                ))}
            </ul>
            <p className="hint">
                {installing
                    ? 'Node.js·Browser SDK(ghost-cursor 포함)를 자동 설치합니다. 라이선스에 동의하는 것으로 진행합니다.'
                    : '처음 실행이면 자동으로 설치를 시작합니다. 실패 시 전체 설치를 다시 누르세요.'}
            </p>
            {error && <p className="error" role="alert">{error}</p>}

            <div className="log" role="log" aria-label="설치 로그">
                {log.length === 0 && <span className="hint">로그</span>}
                {log.map((line, i) => <div key={i}>{line}</div>)}
                <div ref={logEnd}/>
            </div>
        </div>
    );
}

export default Setup;
