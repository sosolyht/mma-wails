import {useEffect, useState} from 'react';
import {ActiveProfiles, SystemUsage} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';
import koreaFlag from 'flag-icons/flags/4x3/kr.svg';
import './App.css';

const REFRESH_MS = 3000;

function startedAt(seconds: number) {
    if (!seconds) return '';
    return new Date(seconds * 1000).toLocaleTimeString('ko-KR', {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
}

const GB = 1024 ** 3;

function Meter({label, percent, detail}: {label: string, percent: number, detail: string}) {
    return (
        <div className="meter">
            <span className="meter-label">{label}</span>
            <span className="track"><span className={percent >= 90 ? 'fill high' : 'fill'} style={{width: `${percent}%`}}/></span>
            <span className="meter-value">{detail}</span>
        </div>
    );
}

function App() {
    const [usage, setUsage] = useState<main.Usage>();
    // undefined: not loaded yet, null: Octo Browser unreachable
    const [profiles, setProfiles] = useState<main.Profile[] | null>();

    useEffect(() => {
        let stopped = false;
        let timer: number;
        const refresh = async () => {
            SystemUsage().then((u) => !stopped && setUsage(u)).catch(() => {});
            let next: main.Profile[] | null;
            try {
                next = await ActiveProfiles();
            } catch {
                next = null;
            }
            if (stopped) return;
            setProfiles(next);
            // scheduled after the answer, so slow calls never overlap
            timer = window.setTimeout(refresh, REFRESH_MS);
        };
        refresh();
        return () => {
            stopped = true;
            window.clearTimeout(timer);
        };
    }, []);

    const connection = profiles === undefined ? {dot: '', text: '확인 중'}
        : profiles === null ? {dot: 'off', text: '연결 안 됨'}
        : {dot: 'on', text: '연결됨'};

    return (
        <div id="App">
            <main>
                <section className="card">
                    <header>
                        <h1>작업 중인 브라우저</h1>
                        {profiles && <span className="count">{profiles.length}</span>}
                        <span className="state"><span className={`dot ${connection.dot}`}/>Octo {connection.text}</span>
                    </header>

                    {profiles === null && (
                        <div className="message">
                            <p>Octo Browser에 연결할 수 없습니다</p>
                            <p>Octo Browser를 실행하면 자동으로 연결됩니다.</p>
                        </div>
                    )}
                    {profiles?.length === 0 && (
                        <div className="message">
                            <p>작업 중인 브라우저가 없습니다</p>
                            <p>Octo Browser에서 프로필을 켜면 여기에 나타납니다.</p>
                        </div>
                    )}
                    {profiles && profiles.length > 0 && (
                        <table>
                            <thead>
                                <tr>
                                    <th>브라우저</th>
                                    <th>접속 IP</th>
                                    <th>시작</th>
                                </tr>
                            </thead>
                            <tbody>
                                {profiles.map((p) => (
                                    <tr key={p.uuid}>
                                        <td className="name" title={p.name}>
                                            <span className={p.state === 'STARTED' ? 'dot on' : 'dot'} title={p.state}/>
                                            {p.name}
                                        </td>
                                        <td>
                                            <span className="address">
                                                {p.country === 'South Korea' &&
                                                    <img className="flag" src={koreaFlag} alt="한국" title="한국"/>}
                                                <span className="ip">{p.ip || '-'}</span>
                                            </span>
                                            {p.country !== 'South Korea' && <span className="country">{p.country}</span>}
                                        </td>
                                        <td className="time">{startedAt(p.startTime)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </section>
            </main>
            <footer>
                <Meter label="CPU" percent={Math.max(usage?.cpu ?? 0, 0)}
                       detail={usage && usage.cpu >= 0 ? `${usage.cpu}%` : '-'}/>
                <Meter label="RAM" percent={usage?.memTotal ? Math.round(100 * usage.memUsed / usage.memTotal) : 0}
                       detail={usage?.memTotal ? `${(usage.memUsed / GB).toFixed(1)} / ${(usage.memTotal / GB).toFixed(1)} GB` : '-'}/>
            </footer>
        </div>
    );
}

export default App;
