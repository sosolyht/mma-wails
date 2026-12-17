import {useEffect, useState} from 'react';
import {AssignProxies, ProxyText, SetProxyText} from '../wailsjs/go/main/App';
import Icon from './Icon';
import LightningFetch from './LightningFetch';
import ManagedProxies from './ManagedProxies';

// The proxy list: one per line, saved in AppData. "자동 배정" gives each profile
// without a proxy the least used one.
export default function Proxies({onChanged}: {onChanged: () => void}) {
    const [tab, setTab] = useState<'own' | 'managed'>('own');
    const [text, setText] = useState('');
    const [saved, setSaved] = useState(''); // 마지막으로 저장된 목록
    const [note, setNote] = useState('');
    const [bad, setBad] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        ProxyText().then(reload).catch(() => {});
    }, []);

    const reload = (t: string) => {
        setText(t);
        setSaved(t);
    };

    const fetched = async (message: string) => {
        setBad([]);
        setNote(message);
        reload(await ProxyText());
        onChanged();
    };

    const save = async () => {
        setBusy(true);
        try {
            const r = await SetProxyText(text);
            setBad(r.bad ?? []);
            setNote(`${r.count}개 저장했습니다`);
            reload(await ProxyText());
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
        <section className="sheet" aria-labelledby="proxy-title">
            <header>
                <h1 id="proxy-title">프록시</h1>
                <span className="segmented" role="group" aria-label="프록시 종류">
                    <button aria-pressed={tab === 'own'} onClick={() => setTab('own')}>내 프록시 {lines}</button>
                    <button aria-pressed={tab === 'managed'} onClick={() => setTab('managed')}>Antibrow 프록시</button>
                </span>
            </header>
            {tab === 'managed' ? <ManagedProxies onChanged={onChanged}/> : (
                <>
                    <LightningFetch blocked={text !== saved} onFetched={fetched}/>
                    <label className="hint" htmlFor="proxy-text">한 줄에 하나씩. 주소:포트:아이디:비밀번호, 아이디:비밀번호@주소:포트 모두 됩니다. 앞에 http://, socks5://를 붙여도 됩니다. 접속할 때마다 IP가 바뀌는 프록시는 같은 줄을 쓸 개수만큼 넣으세요</label>
                    <textarea id="proxy-text" value={text} spellCheck={false} onChange={(e) => setText(e.target.value)}/>
                    {bad.length > 0 && <p className="error" role="alert">읽을 수 없어 빼고 저장한 줄: {bad.join(', ')}</p>}
                    <footer>
                        <span className="note" role="status">{note}</span>
                        <button className="act" disabled={busy} onClick={assign}
                                title="프록시가 없는 프로필에 가장 적게 쓰인 프록시를 하나씩 줍니다">자동 배정</button>
                        <button className="primary" disabled={busy} onClick={save}>저장<Icon name="save"/></button>
                    </footer>
                </>
            )}
        </section>
    );
}
