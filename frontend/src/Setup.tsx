import {ReactNode, useEffect, useRef, useState} from 'react';
import {CheckSetup, Install} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';
import {EventsOn} from '../wailsjs/runtime/runtime';
import './Setup.css';

const LOG_LINES = 500;
// Playwright needs Node.js; Octo waits for its own window, so it goes last
const ORDER = ['node', 'playwright', 'octo'];

// Shows the list only once every needed program is there.
function Setup({children}: {children: ReactNode}) {
    const [deps, setDeps] = useState<main.Dependency[]>();
    const [done, setDone] = useState(false);
    const [installing, setInstalling] = useState('');
    const [log, setLog] = useState<string[]>([]);
    const [error, setError] = useState('');
    const logEnd = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const off = EventsOn('setup:log', (line: string) => setLog((l) => [...l.slice(1 - LOG_LINES), line]));
        CheckSetup().then((next) => {
            setDeps(next);
            if (next.every((d) => d.installed)) setDone(true);
        }).catch(() => setDone(true));
        return off;
    }, []);

    // braces matter: newer WebView2 returns a Promise here, which React would call as a cleanup
    useEffect(() => {
        logEnd.current?.scrollIntoView({block: 'nearest'});
    }, [log]);

    // installs whatever is missing, one by one, and stops at the first failure
    const installAll = async () => {
        setError('');
        let next = deps ?? [];
        for (const id of ORDER) {
            const d = next.find((d) => d.id === id);
            if (!d || d.installed) continue;
            setInstalling(id);
            try {
                await Install(id);
            } catch (e) {
                setError(`${d.name} 설치 실패: ${e}`);
            }
            next = await CheckSetup();
            setDeps(next);
            if (!next.find((d) => d.id === id)?.installed) break;
        }
        setInstalling('');
        if (next.every((d) => d.installed)) setDone(true);
    };

    if (done) return <>{children}</>;
    if (!deps) return <div className="setup"><p className="hint">설치 상태를 확인하는 중</p></div>;

    return (
        <div className="setup">
            <header>
                <h1>필수 프로그램</h1>
                <button className="act start" disabled={installing !== ''} onClick={installAll}>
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
            <p className="hint">전체 설치를 누르면 해당 프로그램의 라이선스에 동의하는 것으로 진행합니다.</p>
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
