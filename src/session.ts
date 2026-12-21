import { LocalDoc } from './document'
import { base, type FileData, type Folder } from './files'
import { movedPath } from './links'
import { requiresPreview } from './markdown'
import { setWorkspaceState, workspaceState, type ReadingPosition } from './preferences'

export class Session {
  tabs: LocalDoc[] = []
  active?: LocalDoc
  unnamed = new Set<string>()
  positions = new Map<string, ReadingPosition>()
  history: string[] = []
  index = -1
  private previous = ''
  constructor(
    readonly root: Folder,
    private change: () => void,
    private saved: (path: string) => void,
  ) {
    const state = workspaceState(root)
    this.unnamed = new Set(state.unnamed)
    this.positions = new Map(Object.entries(state.positions ?? {}))
  }
  private make(path: string, data: FileData) {
    const doc = new LocalDoc(this.root, path, data, this.change, this.saved)
    const position = this.positions.get(path)
    if (doc.mode === 'rich') {
      doc.startWithTitle = !doc.text && this.unnamed.has(path)
      try {
        doc.limited = requiresPreview(doc.text)
        if (doc.limited) doc.mode = 'preview'
        if (position?.mode === 'source' || position?.mode === 'preview') doc.mode = position.mode
      } catch {
        doc.mode = 'source'
      }
    }
    if (
      position &&
      Number.isFinite(position.scroll) &&
      Number.isSafeInteger(position.cursor) &&
      Number.isSafeInteger(position.block)
    )
      doc.position = position
    return doc
  }

  async restore(fallback: string, opened: string[]) {
    const state = workspaceState(this.root)
    const last = state.last ?? fallback
    for (const path of new Set([...(state.tabs ?? (last ? [last] : [])), ...opened])) {
      if (!path || this.get(path)) continue
      try {
        this.tabs.push(this.make(path, await this.root.read(path)))
      } catch {
        /* Missing or offline files do not prevent restoring the other tabs. */
      }
    }
    this.active = this.get(opened.at(-1) ?? last) ?? this.tabs.at(-1)
    if (this.active) {
      this.active.focus = !!this.active.position
      this.visit(this.active)
    } else this.change()
  }
  get(path: string | undefined) {
    if (!path) return
    const key = (p: string) => (this.root.insensitive ? p.normalize().toLowerCase() : p)
    const target = key(path)
    return this.tabs.find((d) => key(d.path) === target)
  }
  capture() {
    const doc = this.active
    doc?.capture?.()
    if (doc?.position) this.positions.set(doc.path, doc.position)
  }
  remember = () => {
    this.capture()
    const state = {
      tabs: this.tabs.map((d) => d.path),
      last: this.active?.path ?? '',
      positions: Object.fromEntries(this.positions),
      unnamed: [...this.unnamed],
    }
    const value = JSON.stringify(state)
    if (this.previous !== value) {
      this.previous = value
      setWorkspaceState(this.root, state)?.catch(() => {
        this.previous = ''
      })
    }
  }
  visit(next: LocalDoc, index?: number) {
    this.capture()
    if (next !== this.active) next.focus = !!next.position
    this.active = next
    if (index != null) this.index = index
    else if (this.history[this.index] !== next.path) {
      this.history = [...this.history.slice(0, this.index + 1), next.path].slice(-80)
      this.index = this.history.length - 1
    }
    this.remember()
    this.change()
  }
  private remove(doc: LocalDoc) {
    // The pane unmounts in the following React commit.
    window.setTimeout(() => doc.dispose(), 0)
  }
  close(doc: LocalDoc) {
    this.capture()
    const i = this.tabs.indexOf(doc)
    this.tabs = this.tabs.filter((d) => d !== doc)
    this.remove(doc)
    if (this.active === doc) {
      this.active = undefined
      const next = this.tabs[i] ?? this.tabs.at(-1)
      if (next) this.visit(next)
    }
    this.remember()
    this.change()
  }
  dispose() {
    for (const tab of this.tabs) this.remove(tab)
  }
  async open(path: string, index?: number, discard = false) {
    let tab = this.get(path)
    if (!tab) {
      tab = this.make(path, await this.root.read(path))
      this.tabs = [...this.tabs, tab]
    } else if (discard || tab !== this.active) {
      tab = await this.reload(tab, discard)
    }
    this.visit(tab, index)
    return tab
  }
  async reload(tab: LocalDoc, discard = false) {
    if (tab.composing || tab.saving) return tab
    const version = tab.savedVersion
    const path = tab.path
    let data
    try {
      data = await this.root.read(path)
    } catch (e) {
      if (discard) throw e
      if (tab.path === path && !tab.missing) {
        tab.missing = true
        tab.conflict('无法读取「' + base(path) + '」，文件可能已被移动或删除。你可以另存副本。')
      }
      return tab
    }
    if (!this.tabs.includes(tab)) return this.get(path) ?? tab
    if (tab.path !== path || tab.saving || tab.composing || version !== tab.savedVersion) return tab
    if (!discard && data.kind === 'text' && data.version === version) {
      if (tab.missing) {
        tab.missing = false
        tab.error = ''
        this.change()
      }
      return tab
    }
    // Resolve a pending edit before reporting a conflict (it may have been undone).
    if (!discard && tab.dirty && tab.text !== tab.saved) {
      if (!tab.error) tab.conflict('磁盘上的文件也有修改，已暂停保存。请另存副本，或放弃本地更改。')
      return tab
    }
    this.capture()
    const next = this.make(path, data)
    this.tabs = this.tabs.map((d) => (d === tab ? next : d))
    if (this.active === tab) {
      next.focus = !!document.activeElement?.closest('.area')
      this.active = next
    }
    this.remove(tab)
    this.change()
    return next
  }
  async remap(from: string, to?: string, modified: string[] = []) {
    this.capture()
    const rewrite = (p: string) => movedPath(p, from, to)
    this.positions = new Map([...this.positions].map(([p, v]) => [rewrite(p), v] as const).filter(([p]) => p))
    this.unnamed = new Set([...this.unnamed].map(rewrite).filter(Boolean))
    this.index = this.history.slice(0, this.index + 1).filter(rewrite).length - 1
    this.history = this.history.map(rewrite).filter(Boolean)
    const removed = this.tabs.filter((d) => !rewrite(d.path))
    this.tabs = this.tabs.filter((d) => rewrite(d.path))
    for (const d of removed) this.remove(d)
    if (this.active && removed.includes(this.active)) {
      this.active = this.get(this.history[this.index]) ?? this.tabs.at(-1)
      if (this.active && this.history[this.index] !== this.active.path) this.visit(this.active)
    }
    for (const tab of this.tabs) tab.path = rewrite(tab.path)
    for (const path of modified) {
      const tab = this.get(path)
      if (tab) await this.reload(tab)
    }
    this.remember()
    this.change()
  }

  async flush(doc = this.active) {
    if (!doc) return true
    await doc.uploads
    if (doc.composing) return false
    return !doc.dirty || (await doc.flush())
  }
  async flushAll() {
    for (const tab of this.tabs)
      if (!(await this.flush(tab))) {
        this.visit(tab)
        return false
      }
    return true
  }
}
