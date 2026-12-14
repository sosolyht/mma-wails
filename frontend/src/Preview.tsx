import {useEffect, useState} from 'react';
import {Screenshot} from '../wailsjs/go/main/App';
import {main} from '../wailsjs/go/models';

const CARD_WIDTH = 380;
const CARD_HEIGHT = 250; // picture and caption
const REFRESH_MS = 1000;

export type Hover = {uuid: string, row: DOMRect};

// A card that opens over the list while a row is hovered, like a video preview.
function Preview({profile, row}: {profile: main.Profile, row: DOMRect}) {
    const [image, setImage] = useState('');
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        if (!profile.preview) return;
        let stopped = false;
        let timer: number;
        const refresh = async () => {
            try {
                const next = await Screenshot(profile.uuid);
                if (stopped) return;
                setImage(next);
                setFailed(false);
            } catch {
                if (stopped) return;
                setFailed(true);
            }
            timer = window.setTimeout(refresh, REFRESH_MS);
        };
        refresh();
        return () => {
            stopped = true;
            window.clearTimeout(timer);
        };
    }, [profile.uuid, profile.preview]);

    const below = row.bottom + CARD_HEIGHT <= window.innerHeight;
    const top = below ? row.bottom - 6 : Math.max(row.top - CARD_HEIGHT + 6, 8);
    const left = Math.max(Math.min(row.left + 12, window.innerWidth - CARD_WIDTH - 8), 8);

    const note = !profile.running ? '꺼져 있습니다'
        : !profile.preview ? '나르에서 다시 시작하면 화면이 보입니다'
        : failed ? '화면을 가져오지 못했습니다'
        : '화면을 가져오는 중';

    return (
        <div className={below ? 'preview' : 'preview above'} style={{top, left, width: CARD_WIDTH}}>
            <div className="screen">
                {profile.preview && image
                    ? <img src={image} alt={`${profile.name} 화면`}/>
                    : <p>{note}</p>}
            </div>
            <div className="caption">
                <strong>{profile.name}</strong>
                <span>{profile.preview && image && failed ? '화면이 멈춰 있습니다' : profile.ip}</span>
            </div>
        </div>
    );
}

export default Preview;
