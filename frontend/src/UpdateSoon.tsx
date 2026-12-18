import {useEffect, useState} from 'react';
import {DeferUpdate, UpdateNow} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';

type Soon = {version: string, seconds: number};

// 아무것도 안 돌 때 새 버전이 오면: "10초 뒤 업데이트 후 다시 켜집니다 [지금] [나중에]".
// seconds 0 은 안내 취소 (나중에, 또는 그 사이 무언가 시작됨).
export default function UpdateSoon() {
    const [soon, setSoon] = useState<Soon | null>(null);
    const [left, setLeft] = useState(0);

    useEffect(() => EventsOn('update:soon', (s: Soon) => {
        if (!s.seconds) {
            setSoon(null);
            return;
        }
        setSoon(s);
        setLeft(s.seconds);
    }), []);

    useEffect(() => {
        if (!soon) return;
        const t = window.setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
        return () => window.clearInterval(t);
    }, [soon]);

    if (!soon) return null;
    return (
        <div className="toast" role="status">
            <span>{left > 0 ? `${left}초 뒤 업데이트(${soon.version}) 후 다시 켜집니다` : `업데이트(${soon.version}) 설치 중…`}</span>
            <button onClick={() => UpdateNow().catch(() => {})}>지금</button>
            <button onClick={() => {
                setSoon(null);
                DeferUpdate().catch(() => {});
            }}>나중에</button>
        </div>
    );
}
