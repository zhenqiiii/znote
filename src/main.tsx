import { native, macHost, revealLabel, shortcut, trashName } from './platform'
import { useEffect, useReducer, useRef, useState, type MouseEvent } from 'react'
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
  FolderOpen,
  ListTree,
  PanelLeft,
  Pencil,
  RotateCw,
  Save,
  Star,
  X,
} from 'lucide-react'
import { LocalDoc } from './document'
import {
  base,
  containsPath,
  duplicatePath,
  errorText,
  example,
  isNote,
  join,
  openFolder,
  parent,
  type Entry,
  type FileAction,
  type Folder,
} from './files'
import { FileDialog, type FilePrompt } from './FileDialog'
import { requiresPreview } from './markdown'
import { Pane } from './Pane'
import { FileIcon, Sidebar } from './Sidebar'
import { Menu, Modal, Tool } from './ui'
import { useUpdates } from './Updates'
import { useWorkspaceNames } from './Workspaces'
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

type Action = { type: 'file' | 'folder' | 'rename' | 'copy' | 'discard'; dir: string; path?: string }
type History = { paths: string[]; index: number }
const initial: History = { paths: [], index: -1 }

function App() {
  const appearance = useAppearance()
  const updates = useUpdates()
  const [folder, setFolder] = useState<Folder>()
  const names = useWorkspaceNames()
  const rootName = folder ? names.label(folder) : ''
  const [attachments, setAttachments] = useState(defaultLocation)
  const [settings, setSettings] = useState<SettingsSection>()
  const resumeEditing = useRef(false)
  const [doc, setDoc] = useState<LocalDoc>()
  const [, redraw] = useReducer((v) => v + 1, 0)
  const [history, nav] = useState(initial)
  const [dir, selectDir] = useState('')
  const [stars, setStars] = useState<string[]>([])
  const [refresh, refreshTree] = useReducer((v) => v + 1, 0)
  const [savedIn, markSaved] = useState<{ dir: string }>()
  const [collapsed, collapse] = useState(false)
  const [outline, showOutline] = useState(false)
  const [hidden, setHidden] = useState(() => preference('hidden', false))
  const zoom = useZoom()
  const [width, setWidth] = useState(() => preference('width', 260))
  const [more, setMore] = useState(false)
  const [modal, dialog] = useState<Action>()
  const [prompt, setPrompt] = useState<FilePrompt>()
  const [formError, invalid] = useState('')
  const [toast, message] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const search = useRef<HTMLInputElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const path = doc?.path || ''
  const favorite = stars.includes(path)
  const activeName = base(path)
  const folders = parent(path).split('/').filter(Boolean)
  const notify = (text: string) => {
    clearTimeout(timer.current)
    message(text)
    timer.current = window.setTimeout(() => message(''), 4000)
  }
  const begin = () => {
    if (lock.current) return false
    setBusy(true)
    lock.current = true
    return true
  }
  const end = () => {
    lock.current = false
    setBusy(false)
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

  async function load(root: Folder, p: string) {
    const data = await root.read(p)
    const next = new LocalDoc(root, p, data, redraw, (file) => markSaved({ dir: parent(file) }))
    if (next.mode === 'rich') {
      try {
        if (requiresPreview(next.text)) next.mode = 'preview'
      } catch {
        next.mode = 'source'
      }
    }
    setDoc(next)
    selectDir('')
    setWorkspaceState(root, { last: p })
  }

  async function navigate(p: string, index?: number, force = false) {
    if (!folder || !begin()) return
    try {
      await doc?.uploads
      if (!force && doc?.dirty && !(await doc.flush())) return
      await load(folder, p)
      if (index != null) nav({ ...history, index })
      else if (p !== path) {
        const paths = [...history.paths.slice(0, history.index + 1), p].slice(-80)
        nav({ paths, index: paths.length - 1 })
      }
    } catch (e) {
      if (force) {
        setDoc(undefined)
        selectDir('')
      }
      notify(errorText(e))
    } finally {
      end()
    }
  }

  async function activate(action: 'pick' | 'sample' | 'start' | 'workspace', savedPath = '') {
    if (!begin()) return
    const area = document.querySelector<HTMLElement>('.work')
    if (area) area.inert = true
    try {
      await doc?.uploads
      if (doc?.dirty && !(await doc.flush())) return
      await flushPreferences()
      const root = action === 'workspace' ? await folder?.reopen?.(savedPath) : await openFolder(action)
      if (!root) return
      setFolder(root)
      setDoc(undefined)
      selectDir('')
      nav(initial)
      collapse(false)
      const state = workspaceState(root)
      setAttachments(state.attachments ?? defaultLocation)
      setStars(state.stars ?? (root.sample ? ['工作记录/每周计划.md', '读书笔记/阅读清单.md'] : []))
      const last = state.last ?? (root.sample ? example : '')
      if (last) {
        try {
          await load(root, last)
          nav({ paths: [last], index: 0 })
        } catch {
          // The previous file may be on a temporarily unavailable drive.
        }
      }
    } catch (e) {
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

  const ask = (type: Action['type'], dest = dir || parent(path), p?: string) => {
    invalid('')
    dialog({ type, dir: dest, path: p })
  }

  // Only rewrite paths on a component boundary: moving "周报" must leave "周报归档" alone.
  async function updatePaths(root: Folder, source: string, destination?: string) {
    const rewrite = (p: string) => {
      if (!containsPath(source, p)) return p
      return destination ? destination + p.slice(source.length) : ''
    }
    const paths = history.paths.map(rewrite).filter(Boolean)
    const before = history.paths.slice(0, history.index).filter((p) => rewrite(p)).length
    const next = rewrite(path)
    const index = !paths.length ? -1 : next ? before : Math.max(0, before - 1)
    nav({ paths, index })
    changeStars(stars.map(rewrite).filter(Boolean))
    selectDir(rewrite(dir))
    if (path === next) return

    setDoc(undefined)
    setWorkspaceState(root, { last: '' })
    const open = next || paths[index]
    if (open) {
      try {
        await load(root, open)
      } catch (e) {
        notify(errorText(e))
      }
    }
  }

  async function manage(action: FileAction, item: Entry, destination?: string) {
    if (!folder?.manage || !begin()) return
    invalid('')
    try {
      if (action === 'copyPath') {
        await folder.manage(action, item)
        notify('已复制路径')
        return
      }
      if (doc) {
        await doc.uploads
        if (containsPath(item.path, path) && doc.dirty && !(await doc.flush())) {
          setPrompt(undefined)
          notify('当前笔记保存失败，操作已取消。')
          return
        }
      }
      const version = item.path === path ? doc?.savedVersion : undefined
      if (action === 'duplicate') {
        const copy = await duplicatePath(folder, item.path)
        await folder.manage(action, item, copy, version)
        notify('已创建「' + base(copy) + '」')
        refreshTree()
        return
      }
      await folder.manage(action, item, destination, version)
      setPrompt(undefined)
      refreshTree()
      notify(destination ? '已移动到「' + (parent(destination) || rootName) + '」' : '已移到' + trashName)
      await updatePaths(folder, item.path, destination)
    } catch (e) {
      if (prompt) invalid(errorText(e))
      else notify(errorText(e))
    } finally {
      end()
    }
  }

  async function submit(value: string, location?: string) {
    if (!folder || !modal || !begin()) return
    const { type, path: old } = modal
    const target = location ?? modal.dir
    try {
      let name = value.trim()
      if (!name || /[/:\0]/.test(name) || /^\.{1,2}$/.test(name))
        throw new Error('请输入有效名称，不能包含斜杠或冒号。')
      if (type === 'file' || ((type === 'rename' || type === 'copy') && isNote(old || path))) {
        if (!/\.md$/i.test(name) && !(type === 'rename' && isNote(name))) name += '.md'
        if (name.toLowerCase() === '.md') throw new Error('请填写笔记名称。')
      }
      await doc?.uploads
      if (type !== 'copy' && doc?.dirty && !(await doc.flush())) {
        dialog(undefined)
        return
      }
      const dest = join(target, name)
      if (type === 'rename' && old && folder.rename) {
        if (dest === old) {
          dialog(undefined)
          return
        }
        await folder.rename(old, name)
        await updatePaths(folder, old, dest)
      } else if (type === 'folder') {
        await folder.create(dest, { dir: true })
        selectDir(dest)
      } else {
        await folder.create(dest, { text: type === 'copy' ? doc?.raw() : '' })
        await load(folder, dest)
        const paths = [...history.paths.slice(0, history.index + 1), dest]
        nav({ paths, index: paths.length - 1 })
      }
      refreshTree()
      dialog(undefined)
    } catch (e) {
      invalid(errorText(e))
    } finally {
      end()
    }
  }

  const save = async () => {
    if (doc && doc.data.kind === 'text' && (await doc.flush())) notify('已保存到本地')
  }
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
      if (modal || lock.current || document.querySelector('dialog[open]')) return
      if (key === ',') return openSettings('files')
      if (settings) {
        if (key === 's')
          return document.querySelector<HTMLFormElement>('.attachment-settings')?.requestSubmit()
        if (key === '[' || key === 'Escape') return back()
        if (!['n', 'p', 'o'].includes(key)) return
        back()
      }
      if (isZoomKey(key) && doc && doc.data.kind !== 'other') zoom.change(key)
      if (key === 'o') void activate('pick')
      if (key === 'n' && folder) ask('file')
      if (key === 's') void save()
      if (key === 'p') {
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
      // Handle zoom before the editor can interpret the key as a formatting command.
      if (isZoomKey(e.key)) e.stopPropagation()
      else if (e.shiftKey || !['n', 'p', 's', 'o', '[', ']', ','].includes(e.key)) return
      e.preventDefault()
      command(e.key)
    }
    const close = async () => {
      if (lock.current) return false
      const area = document.querySelector<HTMLElement>('.work')
      if (area) area.inert = true
      try {
        await doc?.uploads
        if (doc?.dirty && !(await doc.flush())) {
          back()
          return false
        }
        await flushPreferences()
        return true
      } finally {
        if (area) area.inert = false
      }
    }
    const unload = (e: BeforeUnloadEvent) => {
      if (doc?.dirty) {
        e.preventDefault()
        e.returnValue = true
        void doc.flush()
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
  const hide = collapsed || !folder || !!settings
  return (
    <div
      className={'app' + (macHost ? ' mac' : '') + (hide ? ' collapsed' : '')}
      onMouseDown={drag}
      style={{ '--sidebar': width + 'px' } as React.CSSProperties}
      aria-busy={busy}
    >
      {folder && (
        <Sidebar
          key={folder.id}
          names={names}
          folder={folder}
          active={path}
          savedIn={savedIn}
          refresh={refresh}
          hidden={hidden}
          defaultDir={dir}
          selectDir={selectDir}
          open={navigate}
          pick={(sample) => activate(sample ? 'sample' : 'pick')}
          reopen={(path) => activate('workspace', path)}
          forget={forget}
          openSettings={() => openSettings('files')}
          showUpdate={updates.ready ? () => openSettings('updates') : undefined}
          collapsed={hide}
          collapse={() => collapse(true)}
          refreshTree={refreshTree}
          star={star}
          stars={stars}
          create={(dir, type, path) => ask(type, dir, path)}
          move={(item, dir) => void manage('move', item, join(dir, base(item.path)))}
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
      <main hidden={!!settings} inert={!!settings}>
        <div className="top" data-drag>
          {hide && folder && <Tool label="展开侧边栏" icon={PanelLeft} onClick={() => collapse(false)} />}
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
          <div className="crumbs" title={path} data-drag>
            {folder && (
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
          {doc && (
            <>
              {doc.data.kind === 'text' && (
                <button
                  className={'save-text' + (doc.error ? ' failed' : '')}
                  title={'保存到本地 (' + shortcut('S') + ')'}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={save}
                >
                  {doc.error ? <CircleAlert /> : doc.dirty ? <Save /> : <CheckCircle2 />}
                  <span>
                    {doc.error ? '保存失败' : doc.saving ? '保存中' : doc.dirty ? '未保存' : '已保存'}
                  </span>
                </button>
              )}
              <Tool
                icon={Star}
                label={favorite ? '取消收藏' : '收藏'}
                className={favorite ? 'starred' : ''}
                onClick={() => star(path)}
                size={18}
              />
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
          {doc && (
            <div className="pop">
              <Tool label="更多操作" icon={Ellipsis} size={19} onClick={() => setMore(!more)} />
              {more && (
                <Menu className="right" close={() => setMore(false)}>
                  {doc.data.kind === 'text' && (
                    <>
                      <button onClick={save}>
                        <Save />
                        保存<kbd>{shortcut('S')}</kbd>
                      </button>
                      <button onClick={() => ask('copy', parent(path))}>
                        <Copy />
                        另存副本
                      </button>
                    </>
                  )}
                  {folder?.rename && (
                    <button onClick={() => ask('rename', parent(path), path)}>
                      <Pencil />
                      重命名
                    </button>
                  )}
                  <button
                    onClick={() => {
                      void navigate(path)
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
        {doc ? (
          <Pane
            key={doc.id}
            active={!settings}
            resumeEditing={resumeEditing.current}
            doc={doc}
            open={navigate}
            notify={notify}
            refresh={refreshTree}
            copy={() => ask('copy', parent(path))}
            discard={() => ask('discard')}
            outline={outline}
            closeOutline={() => showOutline(false)}
            zoom={zoom}
            attachments={attachments}
          />
        ) : (
          !busy && (
            <div className="blank">
              <FolderOpen size={40} />
              <h2 title={rootName}>{rootName || 'Znote'}</h2>
              <p>{folder ? '从左侧打开一个文件，或新建 Markdown 笔记。' : '选择一个文件夹来存放笔记。'}</p>
              {folder && (
                <button className="primary" onClick={() => ask('file')}>
                  <FilePlus2 />
                  新建笔记
                </button>
              )}
              {!folder && (
                <button onClick={() => activate('pick')}>
                  <FolderOpen />
                  打开文件夹
                </button>
              )}
            </div>
          )
        )}
      </main>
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
      {busy && <div className="busy" />}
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
