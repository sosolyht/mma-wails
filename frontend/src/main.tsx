import React from 'react'
import {createRoot} from 'react-dom/client'
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css'
import './style.css'
import App from './App'
import Setup from './Setup'
import Splash from './Splash'
import {LogError} from '../wailsjs/go/main/App'

// screen errors go to setup.log
const save = (error: unknown) => {
    const text = error instanceof Error ? error.stack ?? error.message : String(error)
    LogError(text).catch(() => {})
}
window.addEventListener('error', (e) => save(e.error ?? e.message))
window.addEventListener('unhandledrejection', (e) => save(e.reason))

const container = document.getElementById('root')

const root = createRoot(container!)

root.render(
    <React.StrictMode>
        <Splash><Setup><App/></Setup></Splash>
    </React.StrictMode>
)
