import { native } from './platform'
import type { Mode } from './document'
import type { Folder } from './files'
import type { AttachmentLocation } from './attachments'

export type Theme = 'system' | 'light' | 'dark'
export const accents = {
  teal: '松石绿',
  blue: '湖蓝',
  purple: '紫罗兰',
  rose: '玫瑰红',
  orange: '琥珀橙',
  green: '橄榄绿',
  slate: '石板灰',
}
export type Accent = keyof typeof accents
export function isAccent(value: unknown): value is Accent {
  return typeof value === 'string' && Object.hasOwn(accents, value)
}

type Preferences = {
  theme?: Theme
  accent?: Accent
  hidden?: boolean
  width?: number
  zoom?: number
  checkedUpdates?: number
  workspaceNames?: Record<string, string>
}
export type ReadingPosition = { mode: Mode; scroll: number; cursor: number; block: number }
export type WorkspaceState = {
  tabs?: string[]
  layout?: string
  unnamed?: string[]
  positions?: Record<string, ReadingPosition>
  stars?: string[]
  last?: string
  sort?: string
  attachments?: AttachmentLocation
}
let settings: Preferences = {}
let writes = Promise.resolve()

function readLocal(key: string): unknown {
  const raw = localStorage.getItem('znote:' + key)
  if (raw === null) return
  try {
    return JSON.parse(raw)
  } catch {
    // One malformed legacy value must not prevent the other spaces being imported.
    return
  }
}

function localPreferences(): Preferences {
  const theme = readLocal('theme')
  const accent = readLocal('accent')
  const hidden = readLocal('hidden')
  const width = readLocal('width')
  const zoom = readLocal('zoom')
  const checkedUpdates = readLocal('checkedUpdates')
  const names = readLocal('workspaceNames')
  const prefs: Preferences = {}
  if (theme === 'light' || theme === 'dark' || theme === 'system') prefs.theme = theme
  if (isAccent(accent)) prefs.accent = accent
  if (typeof hidden === 'boolean') prefs.hidden = hidden
  if (typeof width === 'number' && width >= 205 && width <= 410) prefs.width = width
  if (typeof zoom === 'number' && Number.isInteger(zoom) && zoom >= 70 && zoom <= 180) prefs.zoom = zoom
  if (typeof checkedUpdates === 'number' && Number.isSafeInteger(checkedUpdates) && checkedUpdates >= 0)
    prefs.checkedUpdates = checkedUpdates
  if (names && typeof names === 'object' && !Array.isArray(names))
    prefs.workspaceNames = Object.fromEntries(
      Object.entries(names).filter(([, name]) => typeof name === 'string'),
    )
  return prefs
}

function localState(path: string): WorkspaceState {
  const stars = readLocal('stars:' + path)
  const last = readLocal('last:' + path)
  const sort = readLocal('sort:' + path)
  const attachments = readLocal('attachments:' + path) as AttachmentLocation | undefined
  const state: WorkspaceState = {}
  const layout = readLocal('layout:' + path)
  if (typeof layout === 'string') state.layout = layout
  for (const key of ['tabs', 'unnamed'] as const) {
    const items = readLocal(key + ':' + path)
    if (Array.isArray(items)) state[key] = items.filter((item) => typeof item === 'string')
  }
  const positions = readLocal('positions:' + path)
  if (positions && typeof positions === 'object' && !Array.isArray(positions))
    state.positions = positions as WorkspaceState['positions']
  if (Array.isArray(stars)) state.stars = stars.filter((item) => typeof item === 'string')
  if (typeof last === 'string') state.last = last
  if (typeof sort === 'string') state.sort = sort
  if (
    (attachments?.anchor === 'workspace' || attachments?.anchor === 'note') &&
    typeof attachments.path === 'string'
  )
    state.attachments = attachments
  return state
}

// Import every workspace before opening any note. These IDs are metadata only,
// never permissions to access the named directories.
export async function initializePreferences() {
  if (!native) {
    try {
      settings = localPreferences()
    } catch {
      settings = {}
    }
    return
  }
  const current = (await native.postMessage({ action: 'preferences' })) as Preferences & {
    storageVersion?: number
  }
  if (current.storageVersion) {
    settings = current
    return
  }
  const paths = new Set<string>()
  for (let i = 0; i < localStorage.length; i++) {
    const match = /^znote:(?:stars|last):(.+)$/s.exec(localStorage.key(i) ?? '')
    if (match) paths.add(match[1])
  }
  const states = Array.from(paths, (path) => ({ path, ...localState(path) }))
  settings = (await native.postMessage({
    action: 'migrate',
    prefs: localPreferences(),
    states,
  })) as Preferences
}

export function preference<K extends keyof Preferences>(key: K, fallback: Required<Preferences>[K]) {
  return settings[key] ?? fallback
}

export function workspaceState(folder: Folder): WorkspaceState {
  if (native) return folder.state ?? {}
  try {
    return localState(folder.id)
  } catch {
    return {}
  }
}

function save(request: Record<string, unknown>, patch: Preferences | WorkspaceState, suffix = '') {
  if (native) {
    const host = native
    const pending = writes.then(async () => {
      await host.postMessage(request)
    })
    writes = pending.catch(() => {
      window.dispatchEvent(new Event('znote:settingsError'))
    })
    return pending
  }
  try {
    for (const [key, value] of Object.entries(patch)) {
      localStorage.setItem('znote:' + key + suffix, JSON.stringify(value))
    }
  } catch {
    // Browser preview also works with local storage disabled.
  }
}

// Display names never participate in opening or authorizing a directory.
export async function saveWorkspaceNames(workspaceNames: Record<string, string>) {
  const prefs = { workspaceNames }
  await save({ action: 'savePreferences', prefs }, prefs)
  settings.workspaceNames = workspaceNames
}

export function setPreferences(prefs: Preferences) {
  Object.assign(settings, prefs)
  save({ action: 'savePreferences', prefs }, prefs)
}

export function setWorkspaceState(folder: Folder, patch: WorkspaceState) {
  folder.state = { ...folder.state, ...patch }
  if (folder.blank) return
  return save(
    { action: 'saveWorkspace', token: folder.token, state: { path: folder.id, ...patch } },
    patch,
    ':' + folder.id,
  )
}

// A pending write uses the current folder token. Wait for it before changing that token or quitting.
export async function flushPreferences() {
  let previous
  do {
    previous = writes
    await previous
  } while (previous !== writes)
}
