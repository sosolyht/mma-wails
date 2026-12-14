import {useEffect, useState} from 'react';
import {UnwatchProfile, WatchProfile} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import {main} from '../wailsjs/go/models';

const CARD_WIDTH = 380;
const CARD_HEIGHT = 250; // picture and caption

export type Hover = {uuid: string, row: DOMRect};

// A card that opens over the list while a row is hovered and plays the
// browser's screen live, from the SDK's connection to it.
function Preview({profile, row}: {profile: main.Profile, row: DOMRect}) {
    const [image, setImage] = useState('');
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        if (!profile.running) return;
        const off = EventsOn(`frame:${profile.uuid}`, (data: string) => setImage(`data:image/jpeg;base64,${data}`));
        WatchProfile(profile.uuid).catch(() => setFailed(true));
        return () => {
            off();
            UnwatchProfile(profile.uuid).catch(() => {});
        };
    }, [profile.uuid, profile.running]);

    const below = row.bottom + CARD_HEIGHT <= window.innerHeight;
    const top = below ? row.bottom - 6 : Math.max(row.top - CARD_HEIGHT + 6, 8);
    const left = Math.max(Math.min(row.left + 12, window.innerWidth - CARD_WIDTH - 8), 8);

    const note = !profile.running ? '꺼져 있습니다'
        : failed ? '화면을 가져오지 못했습니다'
        : '화면을 가져오는 중';

    return (
        <div className={below ? 'preview' : 'preview above'} style={{top, left, width: CARD_WIDTH}}>
            <div className="screen">
                {profile.running && image
                    ? <img src={image} alt={`${profile.name} 화면`}/>
                    : <p>{note}</p>}
            </div>
            <div className="caption">
                <strong>{profile.name}</strong>
                <span>{profile.running ? '실시간' : ''}</span>
            </div>
        </div>
    );
}

export default Preview;
