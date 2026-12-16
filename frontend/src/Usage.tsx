import {main} from '../wailsjs/go/models';

const GB = 1024 ** 3;

function Meter({label, percent, detail}: {label: string, percent: number, detail: string}) {
    return (
        <span className="meter">
            <span className="meter-label">{label}</span>
            <span className="track"><span className={percent >= 90 ? 'fill high' : 'fill'} style={{width: `${percent}%`}}/></span>
            <span className="meter-value">{detail}</span>
        </span>
    );
}

// 로그 제목 오른쪽의 CPU·RAM 게이지. 값을 모르면 '-'로 보인다.
export default function Usage({usage}: {usage?: main.Usage}) {
    const cpu = usage && usage.cpu >= 0 ? usage.cpu : undefined;
    const used = usage?.memUsed ?? 0;
    const total = usage?.memTotal ?? 0;
    return (
        <span className="meters">
            <Meter label="CPU" percent={cpu ?? 0} detail={cpu === undefined ? '-' : `${cpu}%`}/>
            <Meter label="RAM" percent={total ? Math.round(100 * used / total) : 0}
                   detail={total ? `${(used / GB).toFixed(1)} / ${(total / GB).toFixed(1)} GB` : '-'}/>
        </span>
    );
}
