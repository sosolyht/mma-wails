import {ReactNode, useEffect, useRef, useState} from 'react'
import splash from './assets/splash.png'
import {ApplyUpdate, CheckUpdate} from '../wailsjs/go/main/App'
import {EventsOn} from '../wailsjs/runtime/runtime'
import './Splash.css'

const SHOW_MS = 1500
const FADE_MS = 250
const FAILED_MS = 2000

type Step =
    | {kind: 'loading'}
    | {kind: 'updating', version: string, percent: number}
    | {kind: 'failed'}
    | {kind: 'ready'}

// Shows the logo for at least 1.5 seconds while it asks the server for a newer
// version. A newer one is downloaded, swapped in and started, and this window
// closes; the app behind is not mounted until then, so nothing starts twice.
export default function Splash({children}: {children: ReactNode}) {
    const [step, setStep] = useState<Step>({kind: 'loading'})
    const [minDone, setMinDone] = useState(false)
    const [phase, setPhase] = useState<'show' | 'fade' | 'gone'>('show')
    const started = useRef(false)

    useEffect(() => {
        const t = setTimeout(() => setMinDone(true), SHOW_MS)
        return () => clearTimeout(t)
    }, [])

    useEffect(() => EventsOn('update:progress', (p: number) =>
        setStep((s) => s.kind === 'updating' ? {...s, percent: p} : s)), [])

    useEffect(() => {
        if (started.current) return
        started.current = true
        CheckUpdate()
            .then(async (info) => {
                if (!info.available) {
                    setStep({kind: 'ready'})
                    return
                }
                setStep({kind: 'updating', version: info.latest, percent: 0})
                try {
                    await ApplyUpdate() // on success this window closes and the new version opens
                } catch {
                    setStep({kind: 'failed'})
                    setTimeout(() => setStep({kind: 'ready'}), FAILED_MS)
                }
            })
            .catch(() => setStep({kind: 'ready'}))
    }, [])

    const ready = step.kind === 'ready'
    useEffect(() => {
        if (!ready || !minDone) return
        setPhase('fade')
        const t = setTimeout(() => setPhase('gone'), FADE_MS)
        return () => clearTimeout(t)
    }, [ready, minDone])

    return (
        <>
            {ready && children}
            {phase !== 'gone' && (
                <div className={`splash${phase === 'fade' ? ' fade' : ''}`} role="img" aria-label="병무청">
                    <img src={splash} alt="" draggable={false}/>
                    <div className="splash-status" aria-live="polite">
                        {step.kind !== 'failed' && <span className="splash-spinner"/>}
                        <span>{label(step)}</span>
                    </div>
                </div>
            )}
        </>
    )
}

function label(step: Step): string {
    switch (step.kind) {
        case 'updating':
            return `업데이트 중 (${step.version}) ${step.percent}%`
        case 'failed':
            return '업데이트하지 못해 지금 버전으로 켭니다'
        default:
            return '로딩 중'
    }
}
