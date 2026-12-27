import {ReactNode, useEffect, useState} from 'react';
import {CheckProfileProxy, CheckProxy, CreateProfile, DraftIdentity, Kernels, ManagedProxies, ProfileDetail, Regions, RerollLdProfile, UpdateProfile} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';
import Flag from './Flag';
import Icon from './Icon';
import {MANAGED, managedName, proxyName} from './managed';

export type FormTab = 'identity' | 'proxy' | 'note';
const TABS: [FormTab, 'fingerprint' | 'proxy' | 'note', string][] = [
    ['identity', 'fingerprint', '지문'], ['proxy', 'proxy', '프록시'], ['note', 'note', '메모'],
];

type Device = 'desktop' | 'android' | 'ld';
type Hardware = 'host' | 'real'; // real: a machine from Antibrow's library

// One state of the proxy check shown on the identity card.
type Check = {state: 'idle'} | {state: 'busy'} | {state: 'done', result: main.ProxyCheck} | {state: 'error', message: string};

// The phones the SDK draws from, by the names people know them by.
const PHONES: Record<string, string> = {'SM-S936U': '갤럭시 S25+', 'SM-S918U': '갤럭시 S23 울트라', 'moto g05': '모토 G05'};
const phoneName = (model: string) => (model ? PHONES[model] ?? model : '');

function Segmented<T extends string>({label, value, options, onChange, disabled}: {
    label: string, value: T, options: [T, string][], onChange: (v: T) => void, disabled?: boolean,
}) {
    return (
        <div className="field">
            <span className="label">{label}</span>
            <span className="segmented" role="group" aria-label={label}>
                {options.map(([v, text]) => (
                    <button key={v} type="button" aria-pressed={value === v} disabled={disabled}
                            onClick={() => onChange(v)}>{text}</button>
                ))}
            </span>
        </div>
    );
}

// What a site sees of this profile: where it comes out, and the device it claims.
function Info({identity, check, proxy, onReroll, rerolling, actions}: {
    identity?: main.Identity, check: Check, proxy: string, onReroll?: () => void, rerolling?: boolean, actions?: ReactNode,
}) {
    const shown = proxyName(proxy);
    const r = check.state === 'done' ? check.result : undefined;
    const host = identity?.hardware === 'host';
    const rows: [string, string][] = identity ? (identity.device === 'ld' ? [
        ['기기', [identity.manufacturer, identity.model].filter(Boolean).join(' · ') || 'LDPlayer'],
        ['MAC', identity.mac ?? ''],
        ['IMEI', identity.imei ?? ''],
        ['Android ID', identity.androidId ?? ''],
        ['화면', identity.screen],
    ] : [
        ...(identity.real ? [['지문', '실제 기기에서 가져옴'] as [string, string]] : []),
        ['크롬', identity.kernel],
        ['기기', identity.device === 'android'
            ? [`안드로이드${identity.androidVersion ? ` ${identity.androidVersion}` : ''}`, phoneName(identity.model)].filter(Boolean).join(' · ')
            : 'Windows 데스크톱'],
        ['화면', identity.hostScreen ? '이 PC 화면 그대로' : `${identity.screen}${identity.dpr ? ` · ${Math.round(identity.dpr * 100)}%` : ''}`],
        ['GPU', host ? '이 PC 그대로' : identity.gpu.replace(/^ANGLE \(|\)$/g, '').replace(/ Direct3D.*$/, '')],
        ['CPU · RAM', host ? '이 PC 그대로' : `${identity.cores}코어 · ${identity.memory}GB`],
        ['언어', identity.languages?.length ? identity.languages.join(', ') : '첫 시작 때 프록시 나라에 맞춤'],
    ]).filter(([, v]) => v.trim() !== '' && v !== '0코어 · 0GB') as [string, string][] : [];
    return (
        <aside className="info" aria-labelledby="info-title">
            <header><h1 id="info-title">프로필 정보</h1></header>
            <div className="exit" aria-live="polite">
                {identity?.device === 'ld' && <p className="exit-ip dim">테더링</p>}
                {identity?.device !== 'ld' && !proxy && <p className="exit-ip dim">직접 연결</p>}
                {identity?.device !== 'ld' && proxy && check.state === 'idle' && <><p className="exit-ip dim">{shown}</p><p className="exit-sub">확인 전</p></>}
                {identity?.device !== 'ld' && proxy && check.state === 'busy' && <><p className="exit-ip dim">{shown}</p><p className="exit-sub">확인하는 중…</p></>}
                {identity?.device !== 'ld' && proxy && check.state === 'error' && <><p className="exit-ip dim">{shown}</p><p className="exit-sub bad">{check.message}</p></>}
                {identity?.device !== 'ld' && proxy && r && !r.ok && <><p className="exit-ip dim">{shown}</p><p className="exit-sub bad">연결 안 됨 · {r.error}</p></>}
                {identity?.device !== 'ld' && proxy && r?.ok && (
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
            {identity?.device !== 'ld' && identity?.ua && <div className="ua"><span>User-Agent</span><p>{identity.ua}</p></div>}
            {onReroll && (
                <button type="button" className="act reroll" disabled={rerolling} onClick={onReroll}>
                    <Icon name="dice"/>{rerolling ? '만드는 중' : '지문 다시 뽑기'}
                </button>
            )}
            {actions}
        </aside>
    );
}

// The create form (no name given) and the edit form (the profile's name).
export default function ProfileForm({editing, profile, proxies, paid, tab, onTab, onDirty, onSaved, onChecked, leaving, actions}: {
    editing?: string,
    profile?: main.Profile, // the list's row of the profile, kept fresh
    proxies: string[],
    paid: boolean, // real devices and Antibrow's own proxies
    tab: FormTab,
    onTab: (t: FormTab) => void,
    onDirty: (dirty: boolean) => void, // something is typed that is not saved
    onSaved: (name: string, start: boolean) => void,
    onChecked: () => void,
    leaving?: ReactNode,
    actions?: ReactNode,
}) {
    const creating = editing === undefined;
    const [loaded, setLoaded] = useState(creating);
    const running = !!profile?.running;
    const [name, setName] = useState('');
    const [group, setGroup] = useState('');
    const [regionNames, setRegionNames] = useState<string[]>([]);
    const [tags, setTags] = useState<string[]>([]);
    const [note, setNote] = useState('');
    const [proxy, setProxy] = useState('');
    const [proxyTouched, setProxyTouched] = useState(creating);
    const [canvasNoise, setCanvasNoise] = useState(true);
    const [followLang, setFollowLang] = useState(false);
    const [device, setDevice] = useState<Device>('desktop');
    const [hardware, setHardware] = useState<Hardware>('host');
    const real = device === 'android' || hardware === 'real';
    const [managed, setManaged] = useState<main.ManagedProxy[]>([]);
    useEffect(() => {
        if (paid) ManagedProxies().then((m) => setManaged(m.proxies ?? [])).catch(() => {});
    }, [paid, proxies]);
    useEffect(() => {
        Regions().then((list) => setRegionNames((list ?? []).map((r) => r.name))).catch(() => {});
    }, []);
    const [kernels, setKernels] = useState<main.Kernel[]>([]);
    const [kernel, setKernel] = useState('');
    const [savedKernel, setSavedKernel] = useState('');
    const [draft, setDraft] = useState<main.Draft>();
    const [identity, setIdentity] = useState<main.Identity>();
    const ld = device === 'ld' || profile?.device === 'ld' || identity?.device === 'ld';
    const [drafting, setDrafting] = useState(false);
    const [check, setCheck] = useState<Check>({state: 'idle'});

    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);

    const touch = () => onDirty(true);

    useEffect(() => {
        Kernels().then((k) => {
            setKernels(k.kernels ?? []);
            setKernel((v) => v || k.default);
        }).catch((e) => setError(`크롬 버전 목록을 받지 못했습니다: ${e}`));
        if (editing === undefined) return;
        ProfileDetail(editing).then((d) => {
            setName(d.name);
            setGroup(d.group);
            setTags(d.tags ?? []);
            setNote(d.note);
            setProxy(d.proxy);
            setCanvasNoise(d.canvasNoise);
            setFollowLang(d.followExitLanguage);
            setIdentity(d.identity);
            if (d.identity?.device === 'ld' || d.identity?.device === 'android' || d.identity?.device === 'desktop') {
                setDevice(d.identity.device);
            }
            setKernel(d.identity?.kernel ?? '');
            setSavedKernel(d.identity?.kernel ?? '');
            setLoaded(true);
        }).catch((e) => setError(`프로필을 읽지 못했습니다: ${e}`));
    }, [editing]);

    // the first start settles the languages, and a new Chrome its version
    useEffect(() => {
        if (editing !== undefined && loaded) ProfileDetail(editing).then((d) => setIdentity(d.identity)).catch(() => {});
    }, [running]); // eslint-disable-line react-hooks/exhaustive-deps

    // the create form shows the identity it will save, made again on each choice
    const reroll = async () => {
        setDrafting(true);
        try {
            if (!creating && editing && (profile?.device === 'ld' || identity?.device === 'ld')) {
                setIdentity(await RerollLdProfile(editing));
                setError('');
            } else if (creating) {
                const d = await DraftIdentity(main.Fingerprint.createFrom({device, hardware, kernel, real: device === 'ld' ? false : real}));
                setDraft(d);
                setIdentity(d.identity);
                setError('');
            }
        } catch (e) {
            if (creating) {
                setDraft(undefined);
                setIdentity(undefined);
            }
            setError(String(e));
        }
        setDrafting(false);
    };
    useEffect(() => {
        if (creating) reroll();
    }, [device, hardware, kernel]); // eslint-disable-line react-hooks/exhaustive-deps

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
            onChecked();
        } catch (e) {
            setCheck({state: 'error', message: String(e)});
        }
    };

    const save = async (start: boolean) => {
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
            kernel: creating ? '' : (kernel !== savedKernel ? kernel : ''),
            fingerprint: {device, hardware, kernel, real},
            persona: draft?.persona,
        });
        try {
            await (creating ? CreateProfile(form) : UpdateProfile(editing, form));
            onSaved(name.trim(), start);
        } catch (e) {
            setError(String(e));
            setSaving(false);
        }
    };

    const proxyShown = proxy.trim();
    const kernelChoices = creating && device === 'android' ? androidKernels : kernels;
    // an unchanged proxy shows the list's last check until it is checked here
    const seen: Check = check.state === 'idle' && !proxyTouched && profile?.check ? {state: 'done', result: profile.check} : check;
    const moving = !creating && kernel !== savedKernel;

    const pick = <T,>(set: (v: T) => void) => (v: T) => {
        set(v);
        touch();
    };
    useEffect(() => {
        if (ld && tab === 'proxy') onTab('identity');
    }, [ld, tab]); // eslint-disable-line react-hooks/exhaustive-deps
    const blocked = saving || !loaded || (creating && !draft);
    const tabs = ld ? TABS.filter(([id]) => id !== 'proxy') : TABS;

    return (
        <>
            <form className="form" aria-labelledby="form-title" aria-busy={!loaded} onChange={touch} onSubmit={(e) => {
                e.preventDefault();
                save(false);
            }}>
                <header>
                    <h1 id="form-title">{creating ? '새 프로필 만들기' : editing}</h1>
                    {running && <span className="count">켜져 있음 · 바꾼 설정은 다음 시작부터</span>}
                </header>
                {leaving}
                <div className="form-scroll">
                    <div className="field">
                        <label htmlFor="sheet-name">이름</label>
                        <input id="sheet-name" autoFocus={creating} value={name} disabled={running || (!creating && ld)} autoComplete="off" spellCheck={false}
                               title={running ? '켜져 있는 프로필은 이름을 바꿀 수 없습니다' : (!creating && ld) ? 'LD 프로필 이름은 바꿀 수 없습니다' : undefined}
                               onChange={(e) => setName(e.target.value)}/>
                    </div>
                    <div className="field">
                        <label htmlFor="sheet-region">그룹</label>
                        <select id="sheet-region" value={group} disabled={running}
                                onChange={(e) => { setGroup(e.target.value); touch(); }}>
                            <option value="">없음</option>
                            {group && !regionNames.includes(group) && <option value={group}>{group}</option>}
                            {regionNames.map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                        <p className="field-hint">그룹 화면에서 만든 이름과 같아야 봇 시작 대상이 됩니다.</p>
                    </div>
                    <div className="tabs" role="tablist" aria-label="설정">
                        {tabs.map(([id, icon, label]) => (
                            <button key={id} type="button" role="tab" id={`tab-${id}`} aria-selected={tab === id} aria-controls="tab-panel"
                                    onClick={() => onTab(id)}><Icon name={icon} size={20}/>{label}</button>
                        ))}
                    </div>
                    <div className="tab-panel" id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
                        {tab === 'identity' && (
                            <>
                            {creating ? (
                                <>
                                    <Segmented label="기기" value={device} onChange={pick(setDevice)}
                                               options={[['desktop', 'Windows 데스크톱'], ['android', '안드로이드 폰'], ['ld', 'LDPlayer']]}/>
                                    {device === 'desktop' && (
                                        <Segmented label="하드웨어" value={hardware} onChange={pick(setHardware)}
                                                   options={[['host', '이 PC 그대로'], ['real', '실제 기기']]}/>
                                    )}
                                    {real && device !== 'ld' && (
                                        <p className="field-hint">실제 기기 지문 하나를 통째로 씁니다. 유료 요금제 기능이며, 오른쪽 "지문 다시 뽑기"로 다른 기기를 받습니다.</p>
                                    )}
                                    {device === 'ld' && (
                                        <p className="field-hint">만들면 LDPlayer 인스턴스가 생기고, 오른쪽에서 기종·MAC·IMEI를 다시 뽑을 수 있습니다.</p>
                                    )}
                                </>
                            ) : (
                                <p className="field-hint">기기·하드웨어·화면은 만들 때 정해지고 바꿀 수 없습니다. 바꾸면 사이트에는 같은 쿠키를 가진 다른 기기로 보입니다.</p>
                            )}
                            {!ld && <div className="field">
                                <label htmlFor="sheet-kernel">크롬 버전</label>
                                <select id="sheet-kernel" value={kernel} disabled={running} onChange={(e) => setKernel(e.target.value)}>
                                    {kernel && !kernelChoices.some((k) => k.version === kernel) && <option value={kernel}>{kernel}</option>}
                                    {kernelChoices.map((k, i) => (
                                        <option key={k.version} value={k.version}>
                                            {k.version}{i === 0 ? ' · 최신' : ''}{k.installed ? '' : ' · 첫 시작 때 받음'}
                                        </option>
                                    ))}
                                </select>
                            </div>}
                            {!ld && moving && <p className="field-hint warn">크롬 버전을 바꾸면 사이트에는 같은 기기가 브라우저를 업데이트한 것으로 보입니다.</p>}
                            {!ld && <label className="check">
                                <input type="checkbox" checked={canvasNoise} onChange={(e) => setCanvasNoise(e.target.checked)}/>
                                <span>캔버스·WebGL 노이즈<small>끄면 이 PC 그래픽 결과가 그대로 나갑니다</small></span>
                            </label>}
                            {!ld && <label className="check">
                                <input type="checkbox" checked={followLang} onChange={(e) => setFollowLang(e.target.checked)}/>
                                <span>시작할 때마다 언어를 프록시 나라에 맞춤<small>끄면 첫 시작 때 정한 언어를 계속 씁니다</small></span>
                            </label>}
                            </>
                        )}
                        {tab === 'proxy' && (
                            <div className="field">
                                <label htmlFor="sheet-proxy">프록시</label>
                                <div className="proxy-line">
                                    <input id="sheet-proxy" className="mono" list="sheet-proxies" value={proxy} spellCheck={false} autoComplete="off"
                                           onChange={(e) => {
                                               setProxy(e.target.value);
                                               setProxyTouched(true);
                                               setCheck({state: 'idle'});
                                           }}/>
                                    <button type="button" className="act" disabled={!proxyShown || check.state === 'busy'} onClick={runCheck}>
                                        {check.state === 'busy' ? '확인 중' : '연결 확인'}
                                    </button>
                                </div>
                                <p className="field-hint">비워 두면 직접 연결합니다. 저장된 프록시를 고르거나 주소:포트:아이디:비밀번호, 아이디:비밀번호@주소:포트 모양으로 입력하세요. 앞에 http://, socks5://를 붙여도 됩니다.</p>
                            </div>
                        )}
                        {tab === 'note' && (
                            <div className="field">
                                <label htmlFor="sheet-note">메모</label>
                                <textarea id="sheet-note" className="plain-text" rows={6} value={note} onChange={(e) => setNote(e.target.value)}/>
                            </div>
                        )}
                        <datalist id="sheet-proxies">
                            {managed.map((p) => <option key={p.id} value={MANAGED + p.id}>{managedName(p.id)}</option>)}
                            {[...new Set(proxies)].map((p) => <option key={p} value={p}/>)}
                        </datalist>
                    </div>
                </div>
                <footer>
                    <p className="error" role="alert">{error}</p>
                    <button type="submit" className={running ? 'primary' : 'primary soft'} disabled={blocked}>
                        {saving ? (creating ? '만드는 중' : '저장 중') : creating ? '만들기' : '저장'}<Icon name="save"/>
                    </button>
                    {!running && (
                        <button type="button" className="primary" disabled={blocked} onClick={() => save(true)}>
                            {creating ? '만들고 시작' : '저장하고 시작'}<Icon name="play"/>
                        </button>
                    )}
                </footer>
            </form>

            <Info identity={identity} check={seen} proxy={proxyShown} actions={actions}
                  onReroll={(creating && (device === 'ld' || device === 'android' || hardware !== 'host')) || (!creating && ld && !running) ? reroll : undefined} rerolling={drafting}/>
        </>
    );
}
