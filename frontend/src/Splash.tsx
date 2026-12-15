import {ReactNode, useEffect, useState} from 'react'
import splash from './assets/splash.png'
import './Splash.css'

const SHOW_MS = 1500
const FADE_MS = 250

// Shows the logo over the app for 1.5 seconds, then fades it away.
// The app starts behind it, so nothing waits for the logo.
export default function Splash({children}: {children: ReactNode}) {
    const [phase, setPhase] = useState<'show' | 'fade' | 'gone'>('show')

    useEffect(() => {
        const fade = setTimeout(() => setPhase('fade'), SHOW_MS)
        const gone = setTimeout(() => setPhase('gone'), SHOW_MS + FADE_MS)
        return () => {
            clearTimeout(fade)
            clearTimeout(gone)
        }
    }, [])

    return (
        <>
            {children}
            {phase !== 'gone' && (
                <div className={`splash${phase === 'fade' ? ' fade' : ''}`} role="img" aria-label="병무청">
                    <img src={splash} alt="" draggable={false}/>
                </div>
            )}
        </>
    )
}
