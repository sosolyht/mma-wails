import {main} from '../wailsjs/go/models';
import Icon from './Icon';
import logo from './assets/logo.png';
import {capitalize, dateText} from './format';

export type Page = 'profiles' | 'regions' | 'proxies' | 'traffic' | 'log' | 'settings';

// 메뉴 순서와 이름은 여기서 바꾼다.
const MENU = [
    {page: 'profiles', icon: 'profiles', label: '프로필'},
    {page: 'regions', icon: 'map', label: '지역'},
    {page: 'proxies', icon: 'proxy', label: '프록시'},
    {page: 'traffic', icon: 'usage', label: '사용량'},
    {page: 'log', icon: 'log', label: '로그'},
    {page: 'settings', icon: 'settings', label: '설정'},
] as const;

export default function Menu({page, onPage, account, connection}: {
    page: Page, onPage: (page: Page) => void, account?: main.Account, connection: {dot: string, text: string},
}) {
    return (
        <nav className="rail" aria-label="메뉴">
            <span className="brand" title={`Browser ${connection.text}`}>
                <img src={logo} alt="병무청"/><span className={`dot ${connection.dot}`}/>
            </span>
            {MENU.map((m) => (
                <button key={m.page} aria-current={page === m.page ? 'page' : undefined} onClick={() => onPage(m.page)}>
                    <Icon name={m.icon} size={22}/>{m.label}
                </button>
            ))}
            {account && (
                <span className="plan" title={account.expiresAt ? `만료일 ${dateText(account.expiresAt)}` : undefined}>
                    <b>{account.plan ? capitalize(account.plan) : '요금제'}</b>동시 {account.concurrency}개
                </span>
            )}
        </nav>
    );
}
