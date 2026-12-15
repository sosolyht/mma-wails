import {useEffect, useState} from 'react';
import {UnwatchProfile, WatchProfile} from '../wailsjs/go/main/App';
import {EventsOn} from '../wailsjs/runtime/runtime';
import {main} from '../wailsjs/go/models';

// Plays the chosen browser's screen live, from the SDK's connection to it.
export default function LiveScreen({profile}: {profile: main.Profile}) {
    const [image, setImage] = useState('');
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        setImage('');
        setFailed(false);
        if (!profile.running) return;
        const off = EventsOn(`frame:${profile.uuid}`, (data: string) => setImage(`data:image/jpeg;base64,${data}`));
        WatchProfile(profile.uuid).catch(() => setFailed(true));
        return () => {
            off();
            UnwatchProfile(profile.uuid).catch(() => {});
        };
    }, [profile.uuid, profile.running]);

    const note = !profile.running ? '꺼져 있습니다'
        : failed ? '화면을 가져오지 못했습니다'
        : '화면을 가져오는 중';

    return (
        <div className={profile.device === 'android' ? 'screen phone' : 'screen'}>
            {profile.running && image ? <img src={image} alt={`${profile.name} 화면`}/> : <p>{note}</p>}
        </div>
    );
}
