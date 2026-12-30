import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { Check, Monitor, Moon, Palette, Sun } from 'lucide-react'
import { accents, isAccent, preference, setPreferences, type Accent, type Theme } from './preferences'
import { macHost, native } from './platform'
import { Tool } from './ui'

const options = [
  ['light', '浅色', Sun],
  ['dark', '深色', Moon],
  ['system', '跟随系统', Monitor],
] as const
const dark = window.matchMedia('(prefers-color-scheme: dark)')

function currentTheme(): Theme {
  const mode = preference('theme', 'system')
  return mode === 'light' || mode === 'dark' ? mode : 'system'
}

function subscribeToSystem(notify: () => void) {
  dark.addEventListener('change', notify)
  return () => dark.removeEventListener('change', notify)
}

export function useAppearance() {
  const [mode, setMode] = useState(currentTheme)
  const [accent, setAccent] = useState(() => {
    const value = preference('accent', 'teal')
    return isAccent(value) ? value : 'teal'
  })
  const systemDark = useSyncExternalStore(subscribeToSystem, () => dark.matches)
  const isDark = mode === 'system' ? systemDark : mode === 'dark'
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light'
    if (native && !macHost) void native.postMessage({ action: 'darkTitleBar', enabled: isDark })
  }, [isDark])
  useLayoutEffect(() => {
    document.documentElement.dataset.accent = accent
  }, [accent])
  useLayoutEffect(() => {
    const update = (event: Event) => {
      const value = (event as CustomEvent).detail?.accent
      if (isAccent(value)) setAccent(value)
    }
    window.addEventListener('znote:accent', update)
    return () => window.removeEventListener('znote:accent', update)
  }, [])

  const choose = (theme: Theme) => {
    setMode(theme)
    setPreferences({ theme })
  }
  const toggle = (
    <Tool
      className="theme-toggle"
      label={isDark ? '切换到浅色模式' : '切换到深色模式'}
      icon={isDark ? Sun : Moon}
      size={18}
      onClick={() => choose(isDark ? 'light' : 'dark')}
    />
  )
  const section = (
    <section aria-labelledby="appearance-heading">
      <header>
        <h2 id="appearance-heading">
          <Palette />
          外观
        </h2>
      </header>
      <div className="appearance-row">
        <span id="theme-label">视觉模式</span>
        <div className="theme-picker" role="radiogroup" aria-labelledby="theme-label">
          {options.map(([value, label, Icon]) => (
            <label key={value}>
              <input
                type="radio"
                name="theme"
                value={value}
                checked={mode === value}
                onChange={() => choose(value)}
              />
              <Icon size={15} />
              {label}
            </label>
          ))}
        </div>
      </div>
      <div className="appearance-row">
        <span id="accent-label">主题色</span>
        <div className="accent-picker" role="radiogroup" aria-labelledby="accent-label">
          {(Object.keys(accents) as Accent[]).map((value) => (
            <label key={value} data-accent={value} title={accents[value]}>
              <input
                type="radio"
                name="accent"
                value={value}
                aria-label={accents[value]}
                checked={accent === value}
                onChange={() => {
                  setAccent(value)
                  setPreferences({ accent: value })
                }}
              />
              <span>{accent === value && <Check size={15} strokeWidth={3} />}</span>
            </label>
          ))}
        </div>
      </div>
    </section>
  )
  return { toggle, section }
}
