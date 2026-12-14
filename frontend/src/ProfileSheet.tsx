import {useEffect, useRef, useState} from 'react';
import {CheckProfileProxy, CheckProxy, CreateProfile, DraftIdentity, Kernels, ProfileDetail, UpdateProfile} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';
import Flag from './Flag';

type Device = 'desktop' | 'android';
type Hardware = 'host' | 'generated';
type Scale = 'host' | '100' | '125' | '150';

// One state of the proxy check shown on the identity card.
type Check = {state: 'idle'} | {state: 'busy'} | {state: 'done', result: main.ProxyCheck} | {state: 'error', message: string};

// The phones the SDK draws from, by the names people know them by.
const PHONES: Record<string, string> = {'SM-S936U': '갤럭시 S25+', 'SM-S918U': '갤럭시 S23 울트라', 'moto g05': '모토 G05'};
const phoneName = (model: string) => (model ? PHONES[model] ?? model : '');

const lines = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean);

function Segmented<T extends string>({label, value, options, onChange, disabled}: {
    label: string, value: T, options: [T, string][], onChange: (v: T) => void, disabled?: boolean,
}) {
    return (
        <div className="field">
            <span className="field-label">{label}</span>
            <span className="segmented" role="group" aria-label={label}>
                {options.map(([v, text]) => (
                    <button key={v} type="button" aria-pressed={value === v} disabled={disabled}
                            onClick={() => onChange(v)}>{text}</button>
                ))}
            </span>
        </div>
    );
}

// Tags are typed and turned into chips with Enter or a comma.
function Tags({tags, onChange}: {tags: string[], onChange: (t: string[]) => void}) {
    const [text, setText] = useState('');
    const add = () => {
        const t = text.trim().replace(/,$/, '').trim();
        if (t && !tags.includes(t)) onChange([...tags, t]);
        setText('');
    };
    return (
        <div className="tags-input" onClick={(e) => (e.currentTarget.querySelector('input') as HTMLInputElement)?.focus()}>
            {tags.map((t) => (
                <span key={t} className="chip">{t}
                    <button type="button" aria-label={`태그 ${t} 빼기`} onClick={() => onChange(tags.filter((x) => x !== t))}>×</button>
                </span>
            ))}
            <input id="sheet-tags" value={text} placeholder={tags.length ? '' : '입력 후 Enter'}
                   onChange={(e) => setText(e.target.value)}
                   onKeyDown={(e) => {
                       if (e.key === 'Enter' || e.key === ',') {
                           e.preventDefault();
                           add();
                       }
                       if (e.key === 'Backspace' && !text && tags.length) onChange(tags.slice(0, -1));
                   }}
                   onBlur={add}/>
        </div>
    );
}

// What a site sees of this profile: where it comes out, and the device it claims.
function IdentityCard({identity, check, proxy, onReroll, rerolling}: {
    identity?: main.Identity, check: Check, proxy: string, onReroll?: () => void, rerolling?: boolean,
}) {
    const r = check.state === 'done' ? check.result : undefined;
    const host = identity?.hardware === 'host';
    const rows: [string, string][] = identity ? [
        ['크롬', identity.kernel],
        ['기기', identity.device === 'android'
            ? [`안드로이드${identity.androidVersion ? ` ${identity.androidVersion}` : ''}`, phoneName(identity.model)].filter(Boolean).join(' · ')
            : 'Windows 데스크톱'],
        ['화면', identity.hostScreen ? '이 PC 화면 그대로' : `${identity.screen}${identity.dpr ? ` · ${Math.round(identity.dpr * 100)}%` : ''}`],
        ['GPU', host ? '이 PC 그대로' : identity.gpu.replace(/^ANGLE \(|\)$/g, '').replace(/ Direct3D.*$/, '')],
        ['CPU · RAM', host ? '이 PC 그대로' : `${identity.cores}코어 · ${identity.memory}GB`],
        ['언어', identity.languages.length ? identity.languages.join(', ') : '첫 시작 때 프록시 나라에 맞춤'],
    ] : [];
    return (
        <aside className="idcard" aria-label="사이트가 보는 모습">
            <p className="idcard-eyebrow">사이트가 보는 모습</p>
            <div className="exit" aria-live="polite">
                {!proxy && <p className="exit-ip dim">직접 연결</p>}
                {proxy && check.state === 'idle' && <><p className="exit-ip dim">{proxy}</p><p className="exit-sub">확인 전</p></>}
                {proxy && check.state === 'busy' && <><p className="exit-ip dim">{proxy}</p><p className="exit-sub">확인하는 중…</p></>}
                {proxy && check.state === 'error' && <><p className="exit-ip dim">{proxy}</p><p className="exit-sub bad">{check.message}</p></>}
                {proxy && r && !r.ok && <><p className="exit-ip dim">{proxy}</p><p className="exit-sub bad">연결 안 됨 · {r.error}</p></>}
                {proxy && r?.ok && (
                    <>
                        <p className="exit-ip"><Flag code={r.countryCode} title={r.country}/>{r.ip}</p>
                        <p className="exit-sub ok">{[r.city, r.country].filter(Boolean).join(', ')} · {r.latencyMs}ms</p>
                        {r.timezone && <p className="exit-sub">{r.timezone}</p>}
                    </>
                )}
            </div>
            {identity ? (
                <dl>
                    {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd title={v}>{v}</dd></div>)}
                </dl>
            ) : <p className="exit-sub">지문을 만드는 중…</p>}
            {identity?.ua && <p className="ua" title={identity.ua}>{identity.ua}</p>}
            {onReroll && (
                <button type="button" className="reroll" disabled={rerolling} onClick={onReroll}>
                    {rerolling ? '만드는 중' : '지문 다시 뽑기'}
                </button>
            )}
        </aside>
    );
}

// The create form (no name given) and the edit form (the profile's name).
export default function ProfileSheet({editing, lastCheck, proxies, groups, onClose, onSaved}: {
    editing?: string,
    lastCheck?: main.ProxyCheck, // the list's last check of the profile's proxy
    proxies: string[],
    groups: string[],
    onClose: () => void,
    onSaved: (name: string) => void,
}) {
    const creating = editing === undefined;
    const [loaded, setLoaded] = useState(creating);
    const [running, setRunning] = useState(false);
    const [name, setName] = useState('');
    const [group, setGroup] = useState('');
    const [tags, setTags] = useState<string[]>([]);
    const [note, setNote] = useState('');
    const [proxy, setProxy] = useState('');
    const [proxyTouched, setProxyTouched] = useState(creating);
    const [canvasNoise, setCanvasNoise] = useState(true);
    const [followLang, setFollowLang] = useState(false);
    const [bypass, setBypass] = useState('');
    const [splitProxy, setSplitProxy] = useState('');
    const [splitTouched, setSplitTouched] = useState(creating);
    const [splitHosts, setSplitHosts] = useState('');

    const [device, setDevice] = useState<Device>('desktop');
    const [hardware, setHardware] = useState<Hardware>('host');
    const [scale, setScale] = useState<Scale>('125');
    const [kernels, setKernels] = useState<main.Kernel[]>([]);
    const [kernel, setKernel] = useState('');
    const [savedKernel, setSavedKernel] = useState('');
    const [draft, setDraft] = useState<main.Draft>();
    const [identity, setIdentity] = useState<main.Identity>();
    const [drafting, setDrafting] = useState(false);
    const [check, setCheck] = useState<Check>(lastCheck ? {state: 'done', result: lastCheck} : {state: 'idle'});

    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);

    const close = useRef(onClose);
    close.current = onClose;
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    useEffect(() => {
        Kernels().then((k) => {
            setKernels(k.kernels ?? []);
            setKernel((v) => v || k.default);
        }).catch((e) => setError(`크롬 버전 목록을 받지 못했습니다: ${e}`));
        if (editing === undefined) return;
        ProfileDetail(editing).then((d) => {
            setRunning(d.running);
            setName(d.name);
            setGroup(d.group);
            setTags(d.tags ?? []);
            setNote(d.note);
            setProxy(d.proxy);
            setCanvasNoise(d.canvasNoise);
            setFollowLang(d.followExitLanguage);
            setBypass((d.proxyBypass ?? []).join('\n'));
            setSplitProxy(d.splitProxy);
            setSplitHosts((d.splitHosts ?? []).join('\n'));
            setIdentity(d.identity);
            setKernel(d.identity?.kernel ?? '');
            setSavedKernel(d.identity?.kernel ?? '');
            setLoaded(true);
        }).catch((e) => setError(`프로필을 읽지 못했습니다: ${e}`));
    }, [editing]);

    // the create form shows the identity it will save, made again on each choice
    const reroll = async () => {
        if (!creating || !kernel) return;
        setDrafting(true);
        try {
            const d = await DraftIdentity(main.Fingerprint.createFrom({device, hardware, screenScale: scale, kernel}));
            setDraft(d);
            setIdentity(d.identity);
            setError('');
        } catch (e) {
            setDraft(undefined);
            setIdentity(undefined);
            setError(String(e));
        }
        setDrafting(false);
    };
    useEffect(() => {
        reroll();
    }, [device, hardware, scale, kernel]); // eslint-disable-line react-hooks/exhaustive-deps

    const androidKernels = kernels.filter((k) => k.android);
    useEffect(() => {
        // an Android identity needs a Chrome built with the phone patches
        if (creating && device === 'android' && kernel && !kernels.find((k) => k.version === kernel)?.android && androidKernels[0]) {
            setKernel(androidKernels[0].version);
        }
    }, [device, kernels]); // eslint-disable-line react-hooks/exhaustive-deps

    const runCheck = async () => {
        setCheck({state: 'busy'});
        try {
            const r = !proxyTouched && editing !== undefined ? await CheckProfileProxy(editing) : await CheckProxy(proxy);
            setCheck({state: 'done', result: r});
        } catch (e) {
            setCheck({state: 'error', message: String(e)});
        }
    };

    const save = async () => {
        if (saving) return;
        setError('');
        if (!name.trim()) {
            setError('이름을 입력해 주세요');
            return;
        }
        setSaving(true);
        const form = main.ProfileForm.createFrom({
            name, group, tags, note,
            proxy, keepProxy: !proxyTouched,
            canvasNoise, followExitLanguage: followLang,
            proxyBypass: lines(bypass),
            splitProxy, keepSplitProxy: !splitTouched,
            splitHosts: lines(splitHosts),
            kernel: creating ? '' : (kernel !== savedKernel ? kernel : ''),
            fingerprint: {device, hardware, screenScale: scale, kernel},
            persona: draft?.persona,
        });
        try {
            await (creating ? CreateProfile(form) : UpdateProfile(editing, form));
            onSaved(name.trim());
        } catch (e) {
            setError(String(e));
            setSaving(false);
        }
    };

    const proxyShown = proxy.trim();
    const kernelChoices = creating && device === 'android' ? androidKernels : kernels;
    const moving = !creating && kernel !== savedKernel;

    return (
        <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <section className="sheet profile-sheet" role="dialog" aria-modal="true" aria-labelledby="profile-sheet-title">
                <header>
                    <h1 id="profile-sheet-title">{creating ? '새 프로필' : `${editing} 수정`}</h1>
                    {running && <span className="count">켜져 있음 · 바꾼 설정은 다음 시작부터</span>}
                    <button className="act ghost close" aria-label="닫기" onClick={onClose}>닫기</button>
                </header>

                <form className="sheet-body" onSubmit={(e) => {
                    e.preventDefault();
                    save();
                }}>
                    <div className="sheet-form" aria-busy={!loaded}>
                        <fieldset>
                            <div className="field wide">
                                <label className="field-label" htmlFor="sheet-name">이름</label>
                                <input id="sheet-name" autoFocus={creating} value={name} disabled={running}
                                       title={running ? '켜져 있는 프로필은 이름을 바꿀 수 없습니다' : undefined}
                                       placeholder="예: 인스타 03" onChange={(e) => setName(e.target.value)}/>
                            </div>
                            <div className="field-row">
                                <div className="field">
                                    <label className="field-label" htmlFor="sheet-group">그룹</label>
                                    <input id="sheet-group" list="sheet-groups" value={group} placeholder="없음"
                                           onChange={(e) => setGroup(e.target.value)}/>
                                    <datalist id="sheet-groups">{groups.map((g) => <option key={g} value={g}/>)}</datalist>
                                </div>
                                <div className="field">
                                    <label className="field-label" htmlFor="sheet-tags">태그</label>
                                    <Tags tags={tags} onChange={setTags}/>
                                </div>
                            </div>
                            <div className="field wide">
                                <label className="field-label" htmlFor="sheet-note">메모</label>
                                <input id="sheet-note" value={note} placeholder="계정, 용도 등" onChange={(e) => setNote(e.target.value)}/>
                            </div>
                        </fieldset>

                        <fieldset>
                            <legend>프록시</legend>
                            <div className="field wide">
                                <div className="proxy-line">
                                    <input id="sheet-proxy" list="sheet-proxies" value={proxy} aria-label="프록시"
                                           placeholder="없음 (직접 연결)" spellCheck={false}
                                           onChange={(e) => {
                                               setProxy(e.target.value);
                                               setProxyTouched(true);
                                               setCheck({state: 'idle'});
                                           }}/>
                                    <datalist id="sheet-proxies">{proxies.map((p) => <option key={p} value={p}/>)}</datalist>
                                    <button type="button" className="act" disabled={!proxyShown || check.state === 'busy'} onClick={runCheck}>
                                        {check.state === 'busy' ? '확인 중' : '연결 확인'}
                                    </button>
                                </div>
                                <p className="field-hint">저장된 프록시를 고르거나 <code>주소:포트:아이디:비밀번호</code>, <code>socks5://주소:포트</code>로 입력</p>
                            </div>
                        </fieldset>

                        <fieldset>
                            <legend>지문</legend>
                            {creating ? (
                                <>
                                    <Segmented label="기기" value={device} onChange={setDevice}
                                               options={[['desktop', 'Windows 데스크톱'], ['android', '안드로이드 폰']]}/>
                                    {device === 'android' && (
                                        <p className="field-hint">갤럭시 S25+, 갤럭시 S23 울트라, 모토 G05 중 하나와 안드로이드 13~16을 무작위로 고릅니다. 오른쪽 "지문 다시 뽑기"로 바꿀 수 있습니다.</p>
                                    )}
                                    {device === 'desktop' && (
                                        <Segmented label="하드웨어" value={hardware} onChange={setHardware}
                                                   options={[['host', '이 PC 그대로'], ['generated', '새로 생성']]}/>
                                    )}
                                    {device === 'desktop' && hardware === 'generated' && (
                                        <Segmented label="화면 배율" value={scale} onChange={setScale}
                                                   options={[['host', '이 PC'], ['100', '100%'], ['125', '125%'], ['150', '150%']]}/>
                                    )}
                                </>
                            ) : (
                                <p className="field-hint">기기·하드웨어·화면은 만들 때 정해지고 바꿀 수 없습니다. 바꾸면 사이트에는 같은 쿠키를 가진 다른 기기로 보입니다.</p>
                            )}
                            <div className="field">
                                <label className="field-label" htmlFor="sheet-kernel">크롬 버전</label>
                                <select id="sheet-kernel" value={kernel} disabled={running} onChange={(e) => setKernel(e.target.value)}>
                                    {kernel && !kernelChoices.some((k) => k.version === kernel) && <option value={kernel}>{kernel}</option>}
                                    {kernelChoices.map((k, i) => (
                                        <option key={k.version} value={k.version}>
                                            {k.version}{i === 0 ? ' · 최신' : ''}{k.installed ? '' : ' · 첫 시작 때 받음'}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            {moving && <p className="field-hint warn">크롬 버전을 바꾸면 사이트에는 같은 기기가 브라우저를 업데이트한 것으로 보입니다.</p>}
                            <label className="check">
                                <input type="checkbox" checked={canvasNoise} onChange={(e) => setCanvasNoise(e.target.checked)}/>
                                <span>캔버스·WebGL 노이즈<small>끄면 이 PC 그래픽 결과가 그대로 나갑니다</small></span>
                            </label>
                            <label className="check">
                                <input type="checkbox" checked={followLang} onChange={(e) => setFollowLang(e.target.checked)}/>
                                <span>시작할 때마다 언어를 프록시 나라에 맞춤<small>끄면 첫 시작 때 정한 언어를 계속 씁니다</small></span>
                            </label>
                        </fieldset>

                        <details className="advanced" open={!!(bypass || splitHosts)}>
                            <summary>사이트별 프록시</summary>
                            <p className="field-hint">한 줄에 하나씩: <code>example.com</code>, <code>*.example.com</code>, <code>10.0.0.0/8</code>. 둘 중 하나만 쓸 수 있습니다.</p>
                            <div className="field wide">
                                <label className="field-label" htmlFor="sheet-bypass">프록시를 거치지 않을 사이트</label>
                                <textarea id="sheet-bypass" rows={2} value={bypass} spellCheck={false}
                                          disabled={!!splitHosts.trim()} onChange={(e) => setBypass(e.target.value)}/>
                            </div>
                            <div className="field wide">
                                <label className="field-label" htmlFor="sheet-split-hosts">다른 프록시로 보낼 사이트</label>
                                <textarea id="sheet-split-hosts" rows={2} value={splitHosts} spellCheck={false}
                                          disabled={!!bypass.trim()} onChange={(e) => setSplitHosts(e.target.value)}/>
                                <input aria-label="다른 프록시" list="sheet-proxies" value={splitProxy} spellCheck={false}
                                       disabled={!!bypass.trim()} placeholder="그 사이트들이 쓸 http 프록시"
                                       onChange={(e) => {
                                           setSplitProxy(e.target.value);
                                           setSplitTouched(true);
                                       }}/>
                            </div>
                        </details>
                    </div>

                    <IdentityCard identity={identity} check={check} proxy={proxyShown}
                                  onReroll={creating && (device === 'android' || hardware === 'generated') ? reroll : undefined}
                                  rerolling={drafting}/>

                    <footer>
                        <p className="error note" role="alert">{error}</p>
                        <button type="button" className="act" onClick={onClose}>취소</button>
                        <button type="submit" className="act start" disabled={saving || !loaded || (creating && !draft)}>
                            {saving ? (creating ? '만드는 중' : '저장 중') : creating ? '만들기' : '저장'}
                        </button>
                    </footer>
                </form>
            </section>
        </div>
    );
}
