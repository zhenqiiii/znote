import { native, macHost, revealLabel, shortcut, trashName } from './platform'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Copy,
  Ellipsis,
  FilePlus2,
  FileDown,
  Printer,
  Search,
  Settings2,
  FolderOpen,
  ListTree,
  PanelLeft,
  Pencil,
  RefreshCw,
  RotateCw,
  Save,
  Star,
  X,
} from 'lucide-react'
import type { LocalDoc } from './document'
import {
  base,
  external,
  localPath,
  validateName,
  notePath,
  duplicatePath,
  errorText,
  example,
  isHtml,
  isNote,
  join,
  openFolder,
  parent,
  type Entry,
  type FileAction,
  type DragPoint,
  type Folder,
} from './files'
import { FileDialog, type FilePrompt } from './FileDialog'
import { Session } from './session'
import { Tabs } from './Tabs'
import { applyMove, linkPlan, movedPath } from './links'
import { copySource, planImageMoves, planNote, type CopiedNote } from './copyNote'
import { type FindRequest, literal } from './search'
import { printNote, renderedMatches } from './print'
import { useFiles } from './useFiles'
import { Pane } from './Pane'
import { useImageMenu } from './ImageMenu'
import { FileIcon, Sidebar } from './Sidebar'
import { Menu, Modal, Tool } from './ui'
import { useUpdates } from './Updates'
import { useWorkspaceNames, WorkspaceMenu } from './Workspaces'
import { defaultLocation } from './attachments'
import { SettingsPage, type SettingsSection } from './Settings'
import { useAppearance } from './Appearance'
import { isZoomKey, useZoom } from './Zoom'
import {
  flushPreferences,
  initializePreferences,
  preference,
  setPreferences,
  setWorkspaceState,
  workspaceState,
} from './preferences'
import './style.css'
import './motion.css'
import './sync.css'
import { WorkspaceSync } from './workspaceSync'
import { SyncDialog, SyncIndicator } from './Sync'
import { CloneDialog } from './CloneDialog'

type Action = { type: 'file' | 'folder' | 'rename' | 'copy' | 'discard'; dir: string; path?: string }
type ImageChoice = 'include' | 'noteOnly' | 'cancel'

class ConcurrentEdit extends Error {
  constructor() {
    super('笔记有新的修改，本次操作已取消。')
  }
}

function App() {
  const appearance = useAppearance()
  const updates = useUpdates()
  const [folder, setFolder] = useState<Folder>()
  const [spaceMenu, showSpaceMenu] = useState(false)
  const names = useWorkspaceNames()
  const rootName = folder ? names.label(folder) : ''
  const [attachments, setAttachments] = useState(defaultLocation)
  const [settings, setSettings] = useState<SettingsSection>()
  const resumeEditing = useRef(false)
  const [session, setSession] = useState<Session>()
  const doc = session?.active
  const [find, setFind] = useState<FindRequest>()
  const [full, setFull] = useState(false)
  const [confirmLinks, setConfirmLinks] = useState<{
    files: string[]
    dest: string
    resolve: (ok: boolean) => void
  }>()
  const [confirmImages, setConfirmImages] = useState<{
    note: CopiedNote
    moving: boolean
    resolve: (choice: ImageChoice) => void
  }>()
  const [, redraw] = useReducer((v) => v + 1, 0)
  const history = { paths: session?.history ?? [], index: session?.index ?? -1 }
  const [dir, selectDir] = useState('')
  const [stars, setStars] = useState<string[]>([])
  const [refresh, refreshTree] = useReducer((v) => v + 1, 0)
  const [savedIn, markSaved] = useState<{ dir: string }>()
  const [collapsed, collapse] = useState(false)
  const [outline, showOutline] = useState(false)
  const closeOutline = useCallback(() => showOutline(false), [])
  const [hidden, setHidden] = useState(() => preference('hidden', false))
  const zoom = useZoom()
  const [width, setWidth] = useState(() => preference('width', 260))
  const [more, setMore] = useState(false)
  const [modal, dialog] = useState<Action>()
  const [prompt, setPrompt] = useState<FilePrompt>()
  const [formError, invalid] = useState('')
  const [toast, message] = useState('')
  const [operation, setOperation] = useState<'copy' | 'busy'>()
  const busy = !!operation
  const lock = useRef(false)
  const search = useRef<HTMLInputElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const path = doc?.path || ''
  const standalone = external(path)
  const favorite = stars.includes(path)
  const activeName = base(path)
  const folders = parent(path).split('/').filter(Boolean)
  const notify = (text: string) => {
    clearTimeout(timer.current)
    message(text)
    timer.current = window.setTimeout(() => message(''), 4000)
  }
  const images = useImageMenu(session, notify, refreshTree)
  const [cloning, setCloning] = useState(false)
  const sync = useMemo(
    () =>
      session && native && !session.root.sample && !session.root.blank
        ? new WorkspaceSync(session, lock, redraw, refreshTree, notify)
        : undefined,
    [session],
  )
  useEffect(() => sync?.start(), [sync])
  useEffect(() => {
    if (!busy) sync?.onReady()
  }, [sync, busy])
  const begin = (kind: 'copy' | 'busy' = 'busy') => {
    if (lock.current) return false
    setOperation(kind)
    lock.current = true
    return true
  }
  const end = () => {
    lock.current = false
    setOperation(undefined)
  }
  const changeStars = (paths: string[]) => {
    setStars(paths)
    if (folder) setWorkspaceState(folder, { stars: paths })
  }
  const star = (p: string) =>
    changeStars(stars.includes(p) ? stars.filter((item) => item !== p) : [...stars, p])

  function openSettings(section: SettingsSection) {
    if (!folder) return
    if (!settings) resumeEditing.current = !!document.activeElement?.closest('.area')
    setMore(false)
    setSettings(section)
  }
  const back = () => setSettings(undefined)

  async function navigate(
    p: string,
    index?: number,
    force = false,
    find?: FindRequest,
    side?: 'right' | 'bottom',
  ) {
    if (!session || !begin()) return
    try {
      const requested = session.get(p)
      if (!force && !(await prepare())) return
      if (requested) p = requested.path
      if (force && doc?.unsaved && !doc.error) return
      const target = session.layout.current
      const tab = await session.open(p, { index, discard: force })
      if (side && doc)
        session.rearrange(() => {
          if (tab !== doc && target.tabs.includes(doc)) target.selected = doc
          session.layout.move(tab, target, side)
        })
      if (find?.offset != null && tab.mode !== 'source') {
        // Markdown-only matches (e.g. a link destination) have no rendered text.
        const query = find.query!
        const visible = renderedMatches(tab, query)
        if (visible !== [...tab.text.matchAll(literal(query))].length) tab.show('source')
      }
      setFind(find)
      selectDir('')
      back()
    } catch (e) {
      notify(errorText(e))
    } finally {
      end()
    }
  }

  async function activate(
    action: 'pick' | 'sample' | 'start' | 'workspace' | (() => Promise<Folder | null>),
    savedPath = '',
  ) {
    const clone = typeof action === 'function'
    if (!begin()) {
      if (clone) throw Error('正在处理当前空间，请稍后重试。')
      return
    }
    const area = document.querySelector<HTMLElement>('.desk')
    if (area) area.inert = true
    try {
      if (!(await prepare('all'))) {
        if (clone) throw Error('请先保存当前空间的修改，再克隆仓库。')
        return
      }
      session?.remember()
      await flushPreferences()
      await sync?.leave()
      const root = clone
        ? await action()
        : action === 'workspace'
          ? await folder?.reopen?.(savedPath)
          : await openFolder(action)
      if (!root) return
      const next = new Session(root, redraw, (file) => markSaved({ dir: parent(file) }))
      showSpaceMenu(false)
      setCloning(false)
      const opened = (root.opened ?? []).map((p) => localPath(root, p))
      const state = workspaceState(root)
      session?.dispose()
      setSession(next)
      setFolder(root)
      selectDir('')
      setFind(undefined)
      setAttachments(state.attachments ?? defaultLocation)
      setStars(state.stars ?? (root.sample ? ['工作记录/每周计划.md', '读书笔记/阅读清单.md'] : []))
      await next.restore(root.sample ? example : '', opened)
      collapse(external(next.active?.path ?? ''))
      if (opened.length && !next.get(opened.at(-1)!)) notify('无法打开所选笔记，请检查文件位置和访问权限。')
    } catch (e) {
      if (clone) throw e
      notify(errorText(e))
    } finally {
      if (area) area.inert = false
      end()
    }
  }

  async function forget(path: string) {
    if (!folder?.forget) return
    try {
      const workspaces = await folder.forget(path)
      setFolder((current) => (current === folder ? { ...folder, workspaces } : current))
    } catch (error) {
      notify(errorText(error))
    }
  }

  async function newWindow(path = '') {
    if (!folder?.newWindow || !begin()) return
    try {
      await flushPreferences()
      await folder.newWindow(path)
    } catch (e) {
      notify(errorText(e))
    } finally {
      end()
    }
  }

  function openWorkspace(path: string) {
    // A window without a workspace can still have standalone files open.
    if (folder?.blank && !session?.tabs.length) return activate('workspace', path)
    return newWindow(path)
  }

  useEffect(() => {
    const update = (event: Event) => {
      const { workspaces } = (event as CustomEvent).detail
      setFolder((current) => current && { ...current, workspaces })
    }
    window.addEventListener('znote:spaces', update)
    return () => window.removeEventListener('znote:spaces', update)
  }, [])

  const ask = (type: Action['type'], dest = dir || parent(path), p?: string) => {
    if (folder?.blank && type !== 'discard') return notify('请先打开文件夹，选择笔记的保存位置。')
    if (type === 'file') return void createNote(external(dest) ? '' : dest)
    invalid('')
    dialog({ type, dir: dest, path: p })
  }

  async function createNote(target: string) {
    if (!folder || !session || !begin()) return
    try {
      if (!(await prepare())) return
      const name = await notePath(folder, target)
      await folder.create(name, { text: '' })
      await session.open(name, { focusTitle: true })
      selectDir('')
      setFind(undefined)
      refreshTree()
    } catch (e) {
      notify(errorText(e))
    } finally {
      end()
    }
  }

  async function updatePaths(
    source: string,
    destination?: string,
    modified?: string[],
    imagePath?: (p: string) => string | undefined,
  ) {
    if (!session) return
    const rewrite = (p: string) => imagePath?.(p) ?? movedPath(p, source, destination)
    const updated = stars.map(rewrite).filter(Boolean)
    if (updated.some((p, i) => stars[i] !== p) || updated.length !== stars.length) changeStars(updated)
    await session.remap(rewrite, modified)
    selectDir(rewrite(dir))
    refreshTree()
  }

  async function askImages(note: CopiedNote, moving: boolean) {
    const choice = await new Promise<ImageChoice>((resolve) => setConfirmImages({ note, moving, resolve }))
    setConfirmImages(undefined)
    return choice
  }

  // One plan is shared by drag, the move dialog, manual rename and title edits.
  async function relocate(source: string, dest: string, item?: Entry, dragged = false) {
    if (!folder?.rename || !session) return false
    const tab = session.get(source)
    const title = tab?.title
    const version = tab?.savedVersion
    let moveVersion = version
    let images: Awaited<ReturnType<typeof planImageMoves>> | undefined
    if (dragged && item && !item.dir && isNote(source)) {
      const copy = await copySource(folder, source, tab)
      if (copy.note) {
        const choice = await askImages(copy.note, true)
        if (choice === 'cancel') return false
        moveVersion = copy.version
        if (choice === 'include') images = await planImageMoves(folder, dest, attachments, copy.note)
      }
    }
    const edits = external(source) ? [] : await linkPlan(folder, source, dest, images?.lookup)
    if (tab?.dirty || tab?.composing || tab?.savedVersion !== version) throw new ConcurrentEdit()
    const others = edits.filter((e) => e.path !== source).map((e) => e.path)
    if (others.length) {
      const agreed = await new Promise<boolean>((resolve) =>
        setConfirmLinks({ files: others, dest, resolve }),
      )
      setConfirmLinks(undefined)
      if (!agreed) return false
    }
    if (session.tabs.some((t) => t.dirty || t.composing) || tab?.savedVersion !== version)
      throw new ConcurrentEdit()
    if (tab?.title !== title || tab?.titleComposing) return false
    await applyMove(
      folder,
      edits,
      async () => {
        await images?.move()
        try {
          if (item) await folder.manage!('move', item, dest, moveVersion)
          else await folder.rename!(source, base(dest), version)
        } catch (e) {
          await images?.undo()
          throw e
        }
      },
      async () => {
        try {
          if (item) await folder.manage!('move', { ...item, path: dest }, source)
          else await folder.rename!(dest, base(source))
        } finally {
          await images?.undo()
        }
      },
    )
    if (!item && tab?.titleDirty && tab.title === title) tab.editTitle()
    await updatePaths(
      source,
      dest,
      edits.map((e) => e.next),
      images?.lookup,
    )
    return true
  }

  async function saveTitle(tab: LocalDoc) {
    if (!folder?.rename || !tab.titleDirty) return true
    if (tab.titleComposing || tab.error) return false
    const old = tab.path
    const title = tab.title
    try {
      const dest = await notePath(folder, parent(old), title, old)
      if (tab.title !== title || tab.titleComposing) return false
      if (dest === old) tab.editTitle()
      else if (!(await relocate(old, dest))) {
        if (tab.title === title && !tab.titleComposing) tab.editTitle()
        return false
      }
      return !tab.titleDirty && !tab.composing && !tab.dirty
    } catch (error) {
      // The writer may already be typing in the body while links are being checked.
      if (error instanceof ConcurrentEdit || tab.title !== title || tab.titleComposing) return false
      tab.editTitle()
      notify('已保留「' + base(old) + '」。' + errorText(error))
      return false
    }
  }

  async function prepare(target: LocalDoc | 'all' | undefined = doc) {
    if (!session || !target) return true
    if (target !== 'all' && !target.titleDirty) return session.flush(target)
    // Renaming may also update links in other open notes.
    if (!(await session.flushAll())) return false
    const tabs = target === 'all' ? session.tabs : [target]
    for (const tab of tabs) {
      if (!(await saveTitle(tab))) {
        if (target === 'all') session.visit(tab)
        return false
      }
    }
    return true
  }

  async function closeTab(tab: LocalDoc) {
    if (!session || !begin()) return
    try {
      const ok = await prepare(tab)
      if (!ok) {
        session.visit(tab)
        return
      }
      session.close(tab)
      setFind(undefined)
      if (session.active) await session.reload(session.active)
    } catch (e) {
      notify(errorText(e))
    } finally {
      end()
    }
  }

  async function copyFile(item: Entry, point?: DragPoint) {
    const cancelDrag = () => {
      if (point) void folder?.dragFile?.('leave', item.path).catch(() => {})
    }
    if (!folder?.manage || !session || !begin('copy')) return cancelDrag()
    try {
      const target = session.get(item.path)
      if (
        target &&
        (!(await session.flush(target)) || target.error || target.dirty || target.path !== item.path)
      )
        throw Error('文件尚未保存，请先解决保存问题。')
      const { version, note } = await copySource(folder, item.path, target)
      if (point) await folder.dragFile?.('drop', item.path, point, version, note)
      else {
        await folder.manage('copyFile', item, undefined, version, note)
        notify('已复制「' + base(item.path) + '」')
      }
    } catch (e) {
      cancelDrag()
      notify(errorText(e))
    } finally {
      end()
    }
  }

  async function pasteFile(directory: string, ticket?: string) {
    if (!folder?.paste || !begin('copy')) return
    try {
      const source = await folder.paste(directory, ticket)
      if (!source) return
      let path = source
      let count = 0
      if (typeof source !== 'string') {
        const choice = ticket ? await askImages(source, false) : 'include'
        const plan = choice === 'include' ? await planNote(folder, directory, attachments, source) : choice
        const result = await folder.paste(directory, ticket, plan)
        if (choice === 'cancel') return
        if (typeof result !== 'string') throw Error('复制内容已改变，请重新复制。')
        path = result
        if (choice === 'include') count = source.images.length
      }
      refreshTree()
      notify('已复制到「' + path + '」' + (count ? '，包含 ' + count + ' 张图片' : ''))
    } catch (e) {
      notify(errorText(e))
    } finally {
      end()
    }
  }

  async function manage(action: FileAction, item: Entry, destination?: string, dragged = false) {
    if (action === 'copyFile') return copyFile(item)
    if (!folder?.manage || !session || !begin(action === 'duplicate' ? 'copy' : 'busy')) return
    invalid('')
    try {
      if (action === 'copyPath') {
        await folder.manage(action, item)
        notify('已复制路径')
        return
      }
      if (!(await session.flushAll())) {
        setPrompt(undefined)
        notify('当前笔记保存失败，操作已取消。')
        return
      }
      if (action === 'duplicate') {
        const copy = await duplicatePath(folder, item.path)
        const { version, note } = await copySource(folder, item.path, session.get(item.path))
        const plan = note && (await planNote(folder, parent(copy), attachments, note))
        await folder.manage(action, item, copy, version, note, plan)
        notify('已创建「' + base(copy) + '」')
        refreshTree()
        return
      }
      if (action === 'move' && destination) {
        if (!(await relocate(item.path, destination, item, dragged))) return
      } else {
        await folder.manage(action, item, destination, session.get(item.path)?.savedVersion)
        await updatePaths(item.path)
      }
      setPrompt(undefined)
      notify(destination ? '已移动到「' + (parent(destination) || rootName) + '」' : '已移到' + trashName)
    } catch (e) {
      if (prompt) invalid(errorText(e))
      else notify(errorText(e))
    } finally {
      end()
    }
  }

  async function submit(value: string, location?: string) {
    if (!folder || !session || !modal || !begin()) return
    const { type, path: old } = modal
    const target = location ?? modal.dir
    try {
      let name = value.trim()
      validateName(name)
      if ((type === 'rename' || type === 'copy') && isNote(old || path)) {
        if (!/\.md$/i.test(name) && !(type === 'rename' && isNote(name))) name += '.md'
        if (name.toLowerCase() === '.md') throw new Error('请填写笔记名称。')
      }
      await doc?.uploads
      if (type !== 'copy' && !(await session.flushAll())) {
        dialog(undefined)
        return
      }
      const dest = join(target, name)
      if (type === 'rename' && old && folder.rename) {
        if (dest === old) session.get(old)?.editTitle()
        else if (!(await relocate(old, dest))) return
      } else if (type === 'folder') {
        await folder.create(dest, { dir: true })
        selectDir(dest)
      } else {
        const text = doc?.raw() ?? ''
        await folder.create(dest, { text })
        if (doc?.dirty) {
          if (text !== doc.raw()) throw new Error('副本已保存，当前笔记仍有新的修改。')
          session.close(doc)
        }
        await session.open(dest)
        selectDir('')
        setFind(undefined)
      }
      refreshTree()
      dialog(undefined)
    } catch (e) {
      invalid(errorText(e))
    } finally {
      end()
    }
  }

  const save = async (automatic = false, target = doc) => {
    if (!target || target.data.kind !== 'text' || !begin()) return
    try {
      if ((await prepare(target)) && !automatic) notify('已保存到本地')
    } catch (e) {
      notify(errorText(e))
    } finally {
      end()
    }
  }

  // Let the click that left the title finish first. Save, switch and close also
  // commit the draft directly, even when focus has not left the input yet.
  const pendingTitle = session?.tabs.some((t) => t.dirty || t.composing)
    ? undefined
    : session?.tabs.find((t) => t.titleReady && !t.error)
  useEffect(() => {
    if (!pendingTitle || busy || modal || prompt || images.editing) return
    const timer = setTimeout(() => {
      if (pendingTitle.titleReady) void save(true, pendingTitle)
    }, 120)
    return () => clearTimeout(timer)
  }, [pendingTitle, busy, modal, prompt, images.editing])

  function findInFile() {
    if (doc?.data.kind !== 'text') return
    if (isHtml(doc.path) && doc.mode !== 'source') doc.show('source')
    setFind({})
  }

  async function output(action: 'pdf' | 'print') {
    if (!doc || !begin()) return
    try {
      await doc.uploads
      await printNote(doc, action)
    } catch (e) {
      notify(errorText(e))
    } finally {
      end()
    }
  }
  useFiles(session, lock, refreshTree, (p) => navigate(p), notify)
  useEffect(() => {
    const title = settings ? '设置' : activeName || rootName
    document.title = title ? title + ' · Znote' : 'Znote'
  }, [settings, activeName, rootName])
  useEffect(() => {
    const warn = () => notify('无法保存应用设置，请检查数据目录是否可写。')
    window.addEventListener('znote:settingsError', warn)
    void activate('start')
    return () => window.removeEventListener('znote:settingsError', warn)
  }, [])
  useEffect(() => {
    const command = (key: string) => {
      if (images.editing && key === 's') {
        document.querySelector<HTMLButtonElement>('dialog[aria-label="编辑图片"] .primary')?.click()
        return
      }
      if (modal || lock.current || document.querySelector('dialog[open]')) return
      if (key === 'N') return void newWindow()
      if (key === ',') return openSettings('files')
      if (settings && !isZoomKey(key)) {
        if (key === 's')
          return document.querySelector<HTMLFormElement>('.attachment-settings')?.requestSubmit()
        if (key === '[' || key === 'Escape') return back()
        if (!['n', 't', 'p', 'F', 'o'].includes(key)) return
        back()
      }
      if (isZoomKey(key)) zoom.change(key)
      if (key === 'o') void activate('pick')
      if ((key === 'n' || key === 't') && folder) ask('file')
      if (key === 'w' && doc) void closeTab(doc)
      if (key === 'w' && !doc && session && session.tabs.length)
        session.rearrange(() => session.layout.collapse(session.layout.current))
      if (key === 'f') findInFile()
      if ((key === 'next' || key === 'prev') && session && doc) {
        const { tabs } = session
        void navigate(tabs[(tabs.indexOf(doc) + (key === 'next' ? 1 : -1) + tabs.length) % tabs.length].path)
      }
      if (key === 's') void save()
      if (key === 'p' || key === 'F') {
        if (folder?.blank) return notify('请先打开笔记空间，再搜索文件。')
        setFull(key === 'F')
        collapse(false)
        requestAnimationFrame(() => {
          search.current?.focus()
          search.current?.select()
        })
      }
      if (key === '[' && history.index > 0) void navigate(history.paths[history.index - 1], history.index - 1)
      if (key === ']' && history.index + 1 < history.paths.length)
        void navigate(history.paths[history.index + 1], history.index + 1)
    }
    const handleShortcut = (e: KeyboardEvent) => {
      if (settings && e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        command(e.key)
        return
      }
      if ((!e.metaKey && !e.ctrlKey) || e.isComposing || e.altKey) return
      let key = e.key === 'N' && !e.shiftKey ? 'n' : e.key
      if (
        key === 'Tab' ||
        key === 'PageUp' ||
        key === 'PageDown' ||
        (e.shiftKey && ['[', ']', '{', '}'].includes(key))
      )
        key =
          key === 'PageUp' || key === '{' || key === '[' || (key === 'Tab' && e.shiftKey) ? 'prev' : 'next'
      else if (e.shiftKey && key.toLowerCase() === 'f') key = 'F'
      else if (e.shiftKey && key.toLowerCase() === 'n') {
        if (!folder?.newWindow) return
        key = 'N'
      }
      if (
        !isZoomKey(e.key) &&
        !['F', 'N', 'prev', 'next'].includes(key) &&
        (e.shiftKey || !['n', 't', 'w', 'f', 'p', 's', 'o', '[', ']', ','].includes(key))
      )
        return
      e.stopPropagation()
      e.preventDefault()
      if (key !== 'N' || !e.repeat) command(key)
    }
    const close = async () => {
      if (images.editing || !begin()) return false
      const area = document.querySelector<HTMLElement>('.desk')
      if (area) area.inert = true
      try {
        if (!(await prepare('all'))) {
          back()
          return false
        }
        session?.remember()
        await flushPreferences()
        await sync?.leave()
        return true
      } finally {
        end()
        if (area) area.inert = false
      }
    }
    const unload = (e: BeforeUnloadEvent) => {
      session?.remember()
      if (images.editing || session?.tabs.some((t) => t.unsaved)) {
        e.preventDefault()
        e.returnValue = true
        if (begin()) void prepare('all').finally(end)
      }
    }
    window.znoteCommand = command
    window.znoteClose = close
    window.addEventListener('keydown', handleShortcut, true)
    if (!native) window.addEventListener('beforeunload', unload)
    return () => {
      window.removeEventListener('keydown', handleShortcut, true)
      window.removeEventListener('beforeunload', unload)
    }
  })

  const drag = (e: MouseEvent) => {
    if (
      e.button !== 0 ||
      !macHost ||
      !(e.target as Element).closest('[data-drag]') ||
      (e.target as Element).closest('button,input,.menu,dialog')
    )
      return
    void macHost.postMessage({ action: 'drag' })
  }
  const title =
    modal &&
    {
      file: '新建笔记',
      folder: '新建文件夹',
      rename: '重命名',
      copy: '另存副本',
      discard: '放弃未保存的更改？',
    }[modal.type]
  const suggested = modal?.path
    ? base(modal.path)
    : modal?.type === 'copy'
      ? activeName.replace(/(\.[^.]+)?$/, ' 副本$1')
      : ''
  const hide = collapsed || !folder || !!folder.blank || !!settings
  const spaces = {
    names,
    pick: (sample?: boolean) => activate(sample ? 'sample' : 'pick'),
    newWindow: folder?.newWindow ? () => newWindow() : undefined,
    sync: sync ? () => sync.open() : undefined,
    clone: native && folder?.token ? () => setCloning(true) : undefined,
    openWorkspace,
    forget,
  }
  return (
    <div
      className={'app' + (macHost ? ' mac' : '') + (hide ? ' collapsed' : '')}
      onMouseDown={drag}
      style={{ '--sidebar': width + 'px' } as React.CSSProperties}
      aria-busy={busy}
    >
      {folder && !folder.blank && (
        <Sidebar
          key={folder.id}
          spaces={spaces}
          folder={folder}
          full={full}
          setFull={setFull}
          documents={session?.tabs ?? []}
          jump={(p, request) => navigate(p, undefined, false, request)}
          active={standalone ? '' : path}
          savedIn={savedIn}
          refresh={refresh}
          hidden={hidden}
          defaultDir={dir}
          selectDir={selectDir}
          open={navigate}
          split={(p, side) => navigate(p, undefined, false, undefined, side)}
          drop={copyFile}
          paste={pasteFile}
          openSettings={() => openSettings('files')}
          showUpdate={updates.ready ? () => openSettings('updates') : undefined}
          collapsed={hide}
          collapse={() => collapse(true)}
          refreshTree={() => {
            refreshTree()
            if (session) for (const tab of session.layout.visible) void session.reload(tab)
          }}
          star={star}
          stars={stars}
          create={(dir, type, path) => ask(type, dir, path)}
          move={(item, dir) => void manage('move', item, join(dir, base(item.path)), true)}
          manage={(action, item) => {
            if (action === 'move' || action === 'trash') {
              invalid('')
              setPrompt({ action, item })
            } else void manage(action, item)
          }}
          search={search}
        />
      )}
      {!hide && (
        <div
          className="resize"
          onDoubleClick={() => {
            setWidth(260)
            setPreferences({ width: 260 })
          }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              setWidth(Math.max(205, Math.min(e.clientX, 410, window.innerWidth * 0.42)))
          }}
          onPointerUp={() => setPreferences({ width })}
        />
      )}
      {/* Keep the editor mounted so returning from settings preserves history and position. */}
      <main hidden={!!settings} inert={!!settings} onContextMenuCapture={images.context}>
        <div className="top" data-drag>
          {folder?.blank ? (
            <WorkspaceMenu
              {...spaces}
              folder={folder}
              open={spaceMenu}
              toggle={() => showSpaceMenu(!spaceMenu)}
              close={() => showSpaceMenu(false)}
            />
          ) : (
            hide && folder && <Tool label="展开侧边栏" icon={PanelLeft} onClick={() => collapse(false)} />
          )}
          {(!folder?.blank || history.paths.length > 0) && (
            <>
              <Tool
                icon={ArrowLeft}
                label={'后退 (' + shortcut('[') + ')'}
                disabled={history.index <= 0}
                onClick={() => navigate(history.paths[history.index - 1], history.index - 1)}
              />
              <Tool
                icon={ArrowRight}
                label={'前进 (' + shortcut(']') + ')'}
                disabled={history.index + 1 >= history.paths.length}
                onClick={() => navigate(history.paths[history.index + 1], history.index + 1)}
              />
            </>
          )}
          <div className="crumbs" title={path} data-drag>
            {folder && !folder.blank && !standalone && (
              <span className="root-name" title={rootName}>
                {rootName}
              </span>
            )}
            {folders.map((f, i) => (
              <span key={i}>
                <ChevronRight />
                {f}
              </span>
            ))}
            {path && (
              <span className="current-crumb">
                <ChevronRight />
                <FileIcon path={path} size={15} />
                <b>{activeName}</b>
              </span>
            )}
          </div>
          {sync?.enabled && !doc && <SyncIndicator sync={sync} />}
          {doc && (
            <>
              {doc.data.kind === 'text' && (
                <button
                  className={'save-text' + (doc.error ? ' failed' : '')}
                  title={'保存到本地 (' + shortcut('S') + ')'}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void save()}
                >
                  {doc.error ? <CircleAlert /> : doc.unsaved ? <Save /> : <CheckCircle2 />}
                  <span>
                    {doc.error ? '保存失败' : doc.saving ? '保存中' : doc.unsaved ? '未保存' : '已保存'}
                  </span>
                </button>
              )}
              {!standalone && (
                <Tool
                  icon={Star}
                  label={favorite ? '取消收藏' : '收藏'}
                  className={favorite ? 'starred' : ''}
                  onClick={() => star(path)}
                  size={18}
                />
              )}
              {isNote(path) && doc.mode !== 'source' && (
                <Tool
                  icon={ListTree}
                  label="文档大纲"
                  on={outline}
                  onClick={() => showOutline(!outline)}
                  size={18}
                />
              )}
            </>
          )}
          {appearance.toggle}
          {folder?.blank && <Tool label="设置" icon={Settings2} onClick={() => openSettings('files')} />}
          {doc && (
            <div className="pop">
              <Tool label="更多操作" icon={Ellipsis} size={19} onClick={() => setMore(!more)} />
              {more && (
                <Menu className="right" close={() => setMore(false)}>
                  {doc.data.kind === 'text' && (
                    <>
                      <button onClick={() => void save()}>
                        <Save />
                        保存<kbd>{shortcut('S')}</kbd>
                      </button>
                      {!folder?.blank && (
                        <button onClick={() => ask('copy', standalone ? '' : parent(path))}>
                          <Copy />
                          另存副本
                        </button>
                      )}
                    </>
                  )}
                  {doc.data.kind === 'text' && (
                    <button onClick={findInFile}>
                      <Search />
                      文内查找<kbd>{shortcut('F')}</kbd>
                    </button>
                  )}
                  {isNote(path) && doc.data.kind === 'text' && (
                    <>
                      <button onClick={() => void output('pdf')}>
                        <FileDown />
                        导出 PDF
                      </button>
                      <button onClick={() => void output('print')}>
                        <Printer />
                        打印
                      </button>
                    </>
                  )}
                  {folder?.rename && !standalone && (
                    <button onClick={() => ask('rename', parent(path), path)}>
                      <Pencil />
                      重命名
                    </button>
                  )}
                  <button
                    onClick={() => {
                      void (async () => {
                        if (await session?.flush(doc)) await navigate(path, undefined, true)
                      })()
                      refreshTree()
                    }}
                  >
                    <RotateCw />
                    重新读取
                  </button>
                  {folder?.reveal && (
                    <button onClick={() => folder.reveal?.(path)}>
                      <ArrowUpRight />
                      {revealLabel}
                    </button>
                  )}
                </Menu>
              )}
            </div>
          )}
        </div>
        {session && session.tabs.length > 0 ? (
          <Tabs
            session={session}
            open={navigate}
            close={closeTab}
            clear={() => {
              setFind(undefined)
              selectDir('')
              resumeEditing.current = false
            }}
            create={() => ask('file')}
          >
            {(tab, current) =>
              tab ? (
                <Pane
                  remember={session.remember}
                  find={current ? find : undefined}
                  closeFind={() => setFind(undefined)}
                  key={tab.id}
                  active={current && !settings}
                  resumeEditing={resumeEditing.current}
                  doc={tab}
                  open={navigate}
                  notify={notify}
                  refresh={refreshTree}
                  copy={() => ask('copy', standalone ? '' : parent(path))}
                  discard={() => ask('discard')}
                  outline={current && outline}
                  closeOutline={closeOutline}
                  zoom={zoom}
                  sync={
                    current && sync?.enabled && !external(tab.path) ? (
                      <SyncIndicator sync={sync} />
                    ) : undefined
                  }
                  attachments={attachments}
                />
              ) : (
                <div className="blank">
                  <FolderOpen size={33} />
                  <p>从侧栏打开文件，或把标签拖到这里。</p>
                  <button className="primary" onClick={() => ask('file')}>
                    <FilePlus2 />
                    新建笔记
                  </button>
                </div>
              )
            }
          </Tabs>
        ) : (
          (!busy || folder?.blank) && (
            <div className="blank">
              <FolderOpen size={40} />
              <h2 title={rootName}>{rootName || 'Znote'}</h2>
              <p>
                {folder?.blank
                  ? '打开一个文件夹，或将 Markdown、HTML 文件拖到这里。'
                  : folder
                    ? '从左侧打开一个文件，或新建 Markdown 笔记。'
                    : '选择一个文件夹来存放笔记。'}
              </p>
              {folder && !folder.blank ? (
                <button className="primary" onClick={() => ask('file')}>
                  <FilePlus2 />
                  新建笔记
                </button>
              ) : (
                <button className="primary" onClick={() => activate('pick')}>
                  <FolderOpen />
                  打开文件夹
                </button>
              )}
            </div>
          )
        )}
      </main>
      {images.ui}
      {cloning && folder?.token && (
        <CloneDialog token={folder.token} activate={activate} close={() => setCloning(false)} />
      )}
      {sync?.opening && (
        <div className="toast opening-sync sync-spin" role="status">
          <RefreshCw size={15} />
          <span>正在同步「{rootName}」</span>
        </div>
      )}
      {sync && <SyncDialog sync={sync} name={rootName} />}
      {settings && folder && (
        <SettingsPage
          appearance={appearance.section}
          section={settings}
          back={back}
          hidden={hidden}
          toggleHidden={() => {
            setPreferences({ hidden: !hidden })
            setHidden(!hidden)
          }}
          workspace={rootName}
          note={path}
          attachments={attachments}
          saveAttachments={async (location) => {
            await setWorkspaceState(folder, { attachments: location })
            setAttachments(location)
          }}
          updates={updates.section}
        />
      )}
      {operation === 'busy' && <div className="busy" />}
      {toast && (
        <div className="toast" role="status">
          <span>{toast}</span>
          <Tool label="关闭提示" icon={X} size={14} onClick={() => message('')} />
        </div>
      )}
      {prompt && folder && (
        <FileDialog
          {...prompt}
          folder={folder}
          rootName={rootName}
          hidden={hidden}
          busy={busy}
          error={formError}
          resetError={() => invalid('')}
          close={() => setPrompt(undefined)}
          confirm={(destination) => void manage(prompt.action, prompt.item, destination)}
        />
      )}
      {modal && title && (
        <Modal title={title} close={() => dialog(undefined)}>
          {modal.type === 'discard' ? (
            <>
              <p>将重新打开磁盘上的「{activeName}」。当前未保存的内容会丢失。</p>
              <footer>
                <button onClick={() => dialog(undefined)}>取消</button>
                <button
                  className="danger"
                  onClick={() => {
                    dialog(undefined)
                    void navigate(path, undefined, true)
                  }}
                >
                  放弃更改
                </button>
              </footer>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const fields = new FormData(e.currentTarget)
                void submit(String(fields.get('name')), fields.get('location') as string | undefined)
              }}
            >
              {modal.dir && modal.type !== 'rename' ? (
                <select name="location" defaultValue={modal.dir} aria-label="保存位置">
                  <option value="">{rootName}（根目录）</option>
                  {modal.dir.split('/').map((_, i) => {
                    const path = modal.dir
                      .split('/')
                      .slice(0, i + 1)
                      .join('/')
                    return (
                      <option key={path} value={path}>
                        {join(rootName, path)}
                      </option>
                    )
                  })}
                </select>
              ) : (
                <p>{join(rootName, modal.dir) || '/'}</p>
              )}
              <input
                name="name"
                aria-label="名称"
                defaultValue={suggested}
                autoComplete="off"
                placeholder={modal.type === 'file' ? '笔记名称，自动添加 .md' : '名称'}
              />
              {formError && <p className="warning">{formError}</p>}
              <footer>
                <button type="button" onClick={() => dialog(undefined)}>
                  取消
                </button>
                <button className="primary" disabled={busy}>
                  <Check size={15} />
                  {modal.type === 'rename' ? '确定' : modal.type === 'copy' ? '保存' : '创建'}
                </button>
              </footer>
            </form>
          )}
        </Modal>
      )}
      {confirmImages && (
        <Modal
          title={confirmImages.moving ? '同时移动图片？' : '同时复制图片？'}
          close={() => confirmImages.resolve('cancel')}
        >
          <p>
            「{confirmImages.note.name}」引用了 {confirmImages.note.images.length} 张本地图片。
          </p>
          <p>
            {confirmImages.moving
              ? '只移动笔记时，图片会留在原处，笔记中的相对路径会自动更新。'
              : '原笔记和图片都会保留。仅复制笔记时，新空间可能无法显示图片。'}
          </p>
          <footer>
            <button className="left" onClick={() => confirmImages.resolve('cancel')}>
              取消
            </button>
            <button onClick={() => confirmImages.resolve('noteOnly')}>
              {confirmImages.moving ? '仅移动笔记' : '仅复制笔记'}
            </button>
            <button className="primary" onClick={() => confirmImages.resolve('include')}>
              {confirmImages.moving ? '同时移动图片' : '同时复制图片'}
            </button>
          </footer>
        </Modal>
      )}
      {confirmLinks && (
        <Modal title="同时更新其他笔记中的链接？" close={() => confirmLinks.resolve(false)}>
          <p>
            移动或重命名为「{confirmLinks.dest}」后，以下 {confirmLinks.files.length} 篇笔记需要修改相对路径。
          </p>
          <ul className="link-files">
            {confirmLinks.files.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <footer>
            <button onClick={() => confirmLinks.resolve(false)}>取消操作</button>
            <button className="primary" onClick={() => confirmLinks.resolve(true)}>
              继续并更新链接
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}

const root = createRoot(document.getElementById('root')!)
async function start() {
  try {
    await initializePreferences()
    root.render(<App />)
  } catch (error) {
    root.render(
      <main className="app blank">
        <h2>无法载入应用配置</h2>
        <p>{errorText(error)}</p>
        <p>原配置和笔记都已保留。请检查 Znote 数据目录的读写权限。</p>
        <button className="primary" onClick={start}>
          重试
        </button>
      </main>,
    )
  }
}
void start()
