import { Minus, Plus } from 'lucide-react'
import { native } from './platform'
import { useLayoutEffect, useState } from 'react'
import { preference, setPreferences } from './preferences'
import { Tool } from './ui'

const min = 70
const max = 180
const step = 10

export function isZoomKey(key: string) {
  return key === '+' || key === '=' || key === '-' || key === '0'
}

export function useZoom() {
  const [level, setLevel] = useState(() => preference('zoom', 100))
  useLayoutEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--zoom', String(level / 100))
    // The desktop hosts zoom the web view so pointer coordinates and native popups stay aligned.
    if (!native) root.style.zoom = String(level / 100)
  }, [level])
  const change = (key: '+' | '=' | '-' | '0') => {
    // Preference changes are synchronous even when several keystrokes share a render.
    const current = preference('zoom', 100)
    const next = key === '0' ? 100 : Math.max(min, Math.min(max, current + (key === '-' ? -step : step)))
    if (next === current) return
    setPreferences({ zoom: next })
    setLevel(next)
  }
  return { level, change }
}

export type Zoom = ReturnType<typeof useZoom>

export function ZoomControls({ level, change, sync }: Zoom & { sync?: React.ReactNode }) {
  return (
    <div className="zoom">
      {sync}
      <Tool label="缩小" size={14} icon={Minus} disabled={level <= min} onClick={() => change('-')} />
      <button onClick={() => change('0')} title="恢复默认大小">
        {level}%
      </button>
      <Tool label="放大" size={14} icon={Plus} disabled={level >= max} onClick={() => change('+')} />
    </div>
  )
}
