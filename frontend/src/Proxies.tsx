import {useEffect, useRef, useState} from 'react';
import {AssignProxies, ProxyText, SetProxyText} from '../wailsjs/go/main/App';

// The proxy list: one per line, saved in AppData. "자동 배정" gives each profile
// without a proxy the least used one.
export default function Proxies({onClose, onChanged}: {onClose: () => void, onChanged: () => void}) {
    const [text, setText] = useState('');
    const [note, setNote] = useState('');
    const [bad, setBad] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        ProxyText().then(setText).catch(() => {});
    }, []);

    const close = useRef(onClose);
    close.current = onClose;
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const save = async () => {
        setBusy(true);
        try {
            const r = await SetProxyText(text);
            setBad(r.bad ?? []);
            setNote(`${r.count}개 저장했습니다`);
            setText(await ProxyText());
            onChanged();
        } catch (e) {
            setNote(`저장 실패: ${e}`);
        }
        setBusy(false);
    };

    const assign = async () => {
        setBusy(true);
        try {
            const n = await AssignProxies();
            setNote(n ? `프록시가 없던 프로필 ${n}개에 배정했습니다` : '모든 프로필에 이미 프록시가 있습니다');
            onChanged();
        } catch (e) {
            setNote(`배정 실패: ${e}`);
        }
        setBusy(false);
    };

    const lines = text.split('\n').filter((l) => l.trim()).length;

    return (
        <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <section className="sheet" role="dialog" aria-modal="true" aria-labelledby="proxy-title">
                <header>
                    <h1 id="proxy-title">프록시</h1>
                    <span className="count">{lines}</span>
                    <button className="act ghost close" aria-label="닫기" onClick={onClose}>닫기</button>
                </header>
                <p className="hint">한 줄에 하나씩. <code>주소:포트</code>, <code>주소:포트:아이디:비밀번호</code>, <code>socks5://주소:포트</code></p>
                <textarea value={text} spellCheck={false} placeholder={'203.0.113.10:8080\n203.0.113.11:8081'}
                          onChange={(e) => setText(e.target.value)}/>
                {bad.length > 0 && (
                    <p className="error" role="alert">읽을 수 없어 빼고 저장한 줄: {bad.join(', ')}</p>
                )}
                <footer>
                    <span className="note" role="status">{note}</span>
                    <button className="act" disabled={busy} onClick={assign}
                            title="프록시가 없는 프로필에 가장 적게 쓰인 프록시를 하나씩 줍니다">자동 배정</button>
                    <button className="act start" disabled={busy} onClick={save}>저장</button>
                </footer>
            </section>
        </div>
    );
}
