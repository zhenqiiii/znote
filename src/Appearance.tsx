import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { Monitor, Moon, Palette, Sun } from 'lucide-react'
import { preference, setPreferences, type Theme } from './preferences'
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
  const systemDark = useSyncExternalStore(subscribeToSystem, () => dark.matches)
  const isDark = mode === 'system' ? systemDark : mode === 'dark'
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light'
    if (native && !macHost) void native.postMessage({ action: 'darkTitleBar', enabled: isDark })
  }, [isDark])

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
    </section>
  )
  return { toggle, section }
}
