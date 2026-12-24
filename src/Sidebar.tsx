import type { LocalDoc } from './document'
import { literal, type FindRequest } from './search'
import { filesIn } from './links'
import { revealLabel, shortcut } from './platform'
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  type MouseEvent,
  type RefObject,
} from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  ChevronsDownUp,
  Copy,
  ClipboardPaste,
  Files,
  CopyPlus,
  File,
  FileCode2,
  FileJson,
  FilePlus2,
  FileSearch,
  FileText,
  FileType,
  Folder as FolderIcon,
  FolderOpen,
  FolderPlus,
  FolderInput,
  Image,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  PanelBottom,
  Pencil,
  RefreshCw,
  Search,
  Settings2,
  Star,
  Table2,
  Trash2,
  X,
  FileArchive,
  ArrowUpCircle,
} from 'lucide-react'
import {
  base,
  errorText,
  ext,
  isImage,
  isNote,
  parent,
  type Folder,
  type Entry,
  type FileAction,
  type DragPoint,
} from './files'
import { Menu, Tool } from './ui'
import { WorkspaceMenu, type WorkspaceNames } from './Workspaces'
import { FileOrderMenu, orderEntries, readOrder, type FileOrder } from './FileOrder'
import { setWorkspaceState, workspaceState } from './preferences'
import { useTreeDrag } from './useTreeDrag'

type Context = { x: number; y: number; item: Entry }
type Tree = {
  order: FileOrder
  savedIn?: { dir: string }
  folder: Folder
  active: string
  refresh: number
  hidden: boolean
  open: (path: string) => void
  folders: Set<string>
  target: string
  toggle: (path: string) => void
  context: (e: MouseEvent, item: Entry) => void
  drag: ReturnType<typeof useTreeDrag>['start']
}
type Props = {
  full: boolean
  setFull: (full: boolean) => void
  documents: LocalDoc[]
  jump: (path: string, find: FindRequest) => void
  names: WorkspaceNames
  savedIn?: { dir: string }
  folder: Folder
  active: string
  refresh: number
  hidden: boolean
  defaultDir: string
  open: (path: string) => void
  split: (path: string, side: 'right' | 'bottom') => void
  pick: (sample?: boolean) => void
  newWindow?: (path?: string) => void
  drop: (item: Entry, point: DragPoint) => void
  paste: (dir: string, ticket?: string) => void
  sync?: () => void
  clone?: () => void
  reopen: (path: string) => void
  forget: (path: string) => void
  openSettings: () => void
  refreshTree: () => void
  showUpdate?: () => void
  collapsed: boolean
  collapse: () => void
  star: (path: string) => void
  stars: string[]
  selectDir: (path: string) => void
  create: (dir: string, type: 'file' | 'folder' | 'rename', path?: string) => void
  manage: (action: FileAction, item: Entry) => void
  move: (item: Entry, dir: string) => void
  search: RefObject<HTMLInputElement | null>
}

export function FileIcon({ path, size = 16 }: { path: string; size?: number }) {
  const suffix = ext(path)
  if (isNote(path)) return <FileText size={size} />
  if (isImage(path) || suffix === 'svg') return <Image className="purple" size={size} />
  if (suffix === 'json') return <FileJson className="amber" size={size} />
  if (/^(py|js|ts|jsx|tsx|c|html|css|sh|swift|yaml|rs|java)$/.test(suffix))
    return <FileCode2 className="blue" size={size} />
  if (/^(csv|xlsx?|tsv)$/.test(suffix)) return <Table2 className="green" size={size} />
  if (/^(zip|gz|tar|rar)$/.test(suffix)) return <FileArchive size={size} />
  if (/^(pdf|txt|docx?)$/.test(suffix))
    return <FileType className={suffix === 'pdf' ? 'red' : 'blue'} size={size} />
  return <File size={size} />
}

function FileName({ path, dir = false }: { path: string; dir?: boolean }) {
  const name = base(path)
  const dot = name.lastIndexOf('.')
  if (dir || dot <= 0 || name.length - dot > 8) return <span className="name">{name}</span>
  return (
    <span className="filename">
      <span className="name">{name.slice(0, dot)}</span>
      <span className="suffix">{name.slice(dot)}</span>
    </span>
  )
}

const TreeContext = createContext<Tree | null>(null)

function Branch({ dir }: { dir: string }) {
  const tree = useContext(TreeContext)!
  // Each expanded folder receives refreshes, but its rows only depend on visible changes.
  const handlers = useRef(tree)
  useLayoutEffect(() => {
    handlers.current = tree
  })
  const [items, setItems] = useState<Entry[]>()
  const [error, setError] = useState('')
  const { folder, refresh, hidden, order } = tree
  const saved = order.field === 'modified' && tree.savedIn?.dir === dir ? tree.savedIn : undefined
  useEffect(() => {
    let current = true
    setError('')
    folder
      .list(dir, hidden, order.field !== 'name')
      .then((list) => {
        if (!current) return
        const sorted = orderEntries(list, order)
        setItems((old) =>
          old?.length === sorted.length &&
          old.every(
            (e, i) => e.path === sorted[i].path && e.dir === sorted[i].dir && e.link === sorted[i].link,
          )
            ? old
            : sorted,
        )
      })
      .catch((e) => {
        if (current) setError(errorText(e))
      })
    return () => {
      current = false
    }
  }, [folder, dir, refresh, hidden, order, saved])
  if (error) return <div className="tree-message">{error}</div>
  if (!items) return null
  if (!items.length)
    return (
      <div className="tree-message" data-drop-dir={dir}>
        空文件夹
      </div>
    )
  return (
    <Rows
      dir={dir}
      items={items}
      handlers={handlers}
      active={tree.active}
      folders={tree.folders}
      target={tree.target}
    />
  )
}

type RowProps = Pick<Tree, 'active' | 'folders' | 'target'> & {
  dir: string
  items: Entry[]
  handlers: RefObject<Tree>
}

const Rows = memo(function Rows({ dir, items, handlers, active, folders, target }: RowProps) {
  return (
    <div className={dir ? 'branch' : 'root-files'}>
      {items.map((item) => {
        const { path, dir: isDir } = item
        const expanded = folders.has(path)
        const Icon = expanded ? FolderOpen : FolderIcon
        return (
          <div key={path}>
            <div
              data-drop-dir={isDir ? path : undefined}
              data-file-parent={isDir ? undefined : dir}
              onContextMenu={(e) => handlers.current.context(e, item)}
              className={'row' + (path === active ? ' current' : isDir && target === path ? ' target' : '')}
            >
              <button
                className="file"
                title={path}
                onPointerDown={(e) => handlers.current.drag(e, item)}
                aria-expanded={isDir ? expanded : undefined}
                aria-current={path === active ? 'page' : undefined}
                onClick={() => (isDir ? handlers.current.toggle(path) : handlers.current.open(path))}
              >
                {isDir ? (
                  <>
                    <ChevronRight size={13} className="arrow" />
                    <Icon className="folder-icon" size={17} />
                  </>
                ) : (
                  <FileIcon path={path} />
                )}
                <FileName path={path} dir={isDir} />
              </button>
              <button
                className="row-hit"
                aria-label={'操作 ' + path}
                onClick={(e) => handlers.current.context(e, item)}
              >
                <MoreHorizontal size={15} />
              </button>
            </div>
            {isDir && expanded && <Branch dir={path} />}
          </div>
        )
      })}
    </div>
  )
})

type Result = { path: string; offset?: number; snippet?: string }

function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {text
        .split(new RegExp('(' + literal(query).source + ')', 'iu'))
        .map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}
    </>
  )
}

function Matches({
  folder,
  rootName,
  query,
  hidden,
  choose,
  context,
  drag,
  full,
  documents,
}: {
  folder: Folder
  rootName: string
  query: string
  hidden: boolean
  choose: (r: Result) => void
  context: Tree['context']
  drag: Tree['drag']
  full: boolean
  documents: LocalDoc[]
}) {
  const [results, setResults] = useState<Result[]>([])
  const [done, setDone] = useState(false)
  const [skipped, setSkipped] = useState(0)
  const [limit, setLimit] = useState(80)
  const q = query.trim()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setDone(false)
    setSkipped(0)
    setLimit(80)
    setResults([])
    const search = async () => {
      const matches: Result[] = []
      let last = 0
      const skip = () => {
        if (!signal.aborted) setSkipped((v) => v + 1)
      }
      const re = literal(q)
      for await (const path of filesIn(folder, full || hidden, signal, skip)) {
        if (full) {
          if (!isNote(path)) continue
          try {
            const tab = documents.find((d) => d.path === path && d.dirty)
            const file = tab ? undefined : await folder.read(path)
            if (signal.aborted) return
            const text =
              tab?.text ??
              (file?.kind === 'text'
                ? file.content.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
                : undefined)
            if (text === undefined) {
              skip()
              continue
            }
            let end = -1
            for (const hit of text.matchAll(re)) {
              const offset = hit.index!
              if (offset < end) continue
              const left = Math.max(0, offset - 20)
              const start = left + text.slice(left, offset).lastIndexOf('\n') + 1
              const after = offset + q.length
              const newline = text.slice(after, after + 32).indexOf('\n')
              end = after + (newline < 0 ? 32 : newline)
              matches.push({ path, offset, snippet: text.slice(start, end) })
            }
          } catch {
            skip()
          }
        } else if (path.toLocaleLowerCase().includes(q.toLocaleLowerCase())) matches.push({ path })
        if (!signal.aborted && performance.now() - last > 120) {
          last = performance.now()
          setResults([...matches])
        }
      }
      if (!signal.aborted) {
        setResults(matches)
        setDone(true)
      }
    }
    const timer = setTimeout(search, 140)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [folder, q, hidden, full, documents])
  return (
    <div className="matches">
      <small>
        {done ? results.length + ' 个结果' : '正在搜索…'}
        {skipped > 0 ? '，跳过 ' + skipped + ' 个无法读取的项目' : ''}
      </small>
      {results.slice(0, limit).map((result) => {
        const { path, offset, snippet } = result
        return (
          <button
            key={path + ':' + offset}
            title={path}
            onPointerDown={(e) => drag(e, { path, dir: false })}
            onClick={() => choose(result)}
            onContextMenu={(e) => context(e, { path, dir: false })}
          >
            <FileIcon path={path} />
            <div>
              <span className="name">
                <Highlighted text={base(path)} query={q} />
              </span>
              <small>
                <Highlighted text={parent(path) || rootName} query={q} />
              </small>
              {snippet && (
                <span className="snippet">
                  <Highlighted text={snippet} query={q} />
                </span>
              )}
            </div>
          </button>
        )
      })}
      {limit < results.length && <button onClick={() => setLimit(limit + 80)}>显示更多</button>}
    </div>
  )
}
export function Sidebar(props: Props) {
  const { folder, active, refresh, hidden, defaultDir, search, stars, selectDir } = props
  const [folders, setFolders] = useState(new Set<string>())
  const [query, setQuery] = useState('')
  const [context, setContext] = useState<Context>()
  const [canPaste, setCanPaste] = useState(false)
  const [menu, setMenu] = useState('')
  const [order, setOrder] = useState(() => readOrder(workspaceState(folder).sort))
  const [showFiles, setShowFiles] = useState(true)
  const [showStars, setShowStars] = useState(true)
  const scroller = useRef<HTMLDivElement>(null)
  const target = defaultDir || parent(active)
  const close = () => setMenu('')
  function expand(path: string) {
    setFolders((old) => {
      const next = new Set(old)
      for (let p = path; p; p = parent(p)) next.add(p)
      return next.size === old.size ? old : next
    })
    setQuery('')
    setShowFiles(true)
  }
  useEffect(() => {
    if (active) expand(parent(active))
  }, [active])
  useEffect(() => {
    if (defaultDir) expand(defaultDir)
  }, [defaultDir])
  useEffect(() => {
    const container = scroller.current
    if (!container) return
    const move = () => {
      if (!container.closest('.moving'))
        container.querySelector('.current')?.scrollIntoView({ block: 'nearest' })
    }
    const observer = new MutationObserver(move)
    observer.observe(container, { childList: true, subtree: true })
    move()
    const timer = setTimeout(() => observer.disconnect(), 600)
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [active])
  const { dragging, badge, start } = useTreeDrag({
    scroll: scroller,
    expand,
    move: folder.manage ? props.move : undefined,
    dragFile: folder.dragFile,
    drop: props.drop,
    paste: props.paste,
  })
  useEffect(() => {
    let active = true
    setCanPaste(false)
    if (context?.item.dir)
      void folder
        .canPaste?.()
        .then((ok) => {
          if (active) setCanPaste(ok)
        })
        .catch(() => {})
    return () => {
      active = false
    }
  }, [context, folder])
  function paste(dir: string) {
    expand(dir)
    props.paste(dir)
  }
  function clipboard(action: 'copy' | 'paste', el: EventTarget) {
    if (!folder.paste || !(el instanceof HTMLElement)) return false
    const file = el.closest<HTMLElement>('.file[title], .matches button[title]')
    const directory = file?.closest<HTMLElement>('[data-drop-dir]')?.dataset.dropDir
    if (action === 'copy') {
      if (!file || directory != null) return false
      props.manage('copyFile', { path: file.title, dir: false })
    } else paste(directory ?? (file ? parent(file.title) : ''))
    return true
  }
  const tree: Tree = {
    drag: start,
    order,
    savedIn: props.savedIn,
    folder,
    active,
    refresh,
    hidden,
    folders,
    target: defaultDir,
    open: props.open,
    toggle: (path) => {
      const next = new Set(folders)
      if (next.has(path)) {
        next.delete(path)
        selectDir('')
      } else {
        next.add(path)
        selectDir(path)
      }
      setFolders(next)
    },
    context: (e, item) => {
      e.preventDefault()
      const bounds = e.currentTarget.getBoundingClientRect()
      setContext({ x: e.clientX || bounds.right - 12, y: e.clientY || bounds.bottom, item })
    },
  }
  const item = context?.item
  const showRoot = dragging && parent(dragging.path)
  return (
    <aside className={'sidebar' + (dragging ? ' moving' : '')} inert={props.collapsed}>
      <div className="side-top" data-drag>
        <WorkspaceMenu
          folder={folder}
          names={props.names}
          pick={props.pick}
          newWindow={props.newWindow}
          sync={props.sync}
          clone={props.clone}
          reopen={props.reopen}
          forget={props.forget}
          open={menu === 'vault'}
          toggle={() => setMenu(menu === 'vault' ? '' : 'vault')}
          close={close}
        />
        <Tool label="收起侧边栏" icon={PanelLeft} onClick={props.collapse} size={18} />
      </div>
      <div className="search">
        <Tool
          icon={props.full ? FileSearch : Search}
          size={16}
          label={props.full ? '切换到文件名搜索' : '全文搜索'}
          on={props.full}
          onClick={() => {
            props.setFull(!props.full)
            search.current?.focus()
          }}
        />
        <input
          aria-label={props.full ? '全文搜索' : '搜索文件'}
          placeholder={props.full ? '搜索笔记正文' : '搜索文件'}
          value={query}
          ref={search}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setQuery('')
              e.currentTarget.blur()
            }
            if (e.key === 'Enter' && !e.nativeEvent.isComposing)
              scroller.current?.querySelector<HTMLButtonElement>('.matches button')?.click()
          }}
        />
        {query ? (
          <Tool size={14} icon={X} label="清空搜索" onClick={() => setQuery('')} />
        ) : (
          <kbd>{props.full ? shortcut('Shift+F') : shortcut('P')}</kbd>
        )}
      </div>
      <div
        className="tree-scroll"
        ref={scroller}
        tabIndex={-1}
        onContextMenu={(e) => {
          if (e.defaultPrevented || !folder.paste) return
          const path =
            (e.target as HTMLElement).closest<HTMLElement>('[data-drop-dir]')?.dataset.dropDir ?? ''
          tree.context(e, { path, dir: true })
        }}
        onKeyDown={(e) => {
          if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.repeat) return
          const key = e.key.toLowerCase()
          if ((key === 'c' || key === 'v') && clipboard(key === 'c' ? 'copy' : 'paste', e.target))
            e.preventDefault()
        }}
        onCopy={(e) => {
          if (clipboard('copy', e.target)) e.preventDefault()
        }}
        onPaste={(e) => {
          if (clipboard('paste', e.target)) e.preventDefault()
        }}
        onScroll={() => {
          if (menu === 'order') close()
        }}
      >
        {query.trim() ? (
          <Matches
            key={refresh}
            drag={start}
            context={tree.context}
            folder={folder}
            rootName={props.names.label(folder)}
            query={query}
            hidden={hidden}
            full={props.full}
            documents={props.documents}
            choose={({ path, offset }) => {
              setQuery('')
              if (offset == null) props.open(path)
              else props.jump(path, { query: query.trim(), offset })
            }}
          />
        ) : (
          <>
            {stars.length > 0 && (
              <div className="favorites">
                <div className="section-title">
                  <button onClick={() => setShowStars(!showStars)} aria-expanded={showStars}>
                    <ChevronRight className="arrow" />
                    收藏
                  </button>
                </div>
                {showStars &&
                  stars.map((path) => (
                    <div className={'row' + (active === path ? ' star-current' : '')} key={path}>
                      <button
                        className="file"
                        title={path}
                        onPointerDown={(e) => start(e, { path, dir: false })}
                        onClick={() => props.open(path)}
                        onContextMenu={(e) => tree.context(e, { path, dir: false })}
                      >
                        <Star className="starred" size={15} />
                        <FileName path={path} />
                      </button>
                    </div>
                  ))}
              </div>
            )}
            <div className="section-title" data-drop-dir="">
              <button onClick={() => setShowFiles(!showFiles)} aria-expanded={showFiles}>
                <ChevronRight className="arrow" />
                文件
              </button>
              <Tool
                label={'新建笔记 (' + shortcut('N') + ')'}
                icon={FilePlus2}
                size={16}
                onClick={() => props.create(target, 'file')}
              />
              <Tool
                label="新建文件夹"
                icon={FolderPlus}
                size={16}
                onClick={() => props.create(target, 'folder')}
              />
              <FileOrderMenu
                order={order}
                open={menu === 'order'}
                close={close}
                toggle={() => setMenu(menu === 'order' ? '' : 'order')}
                choose={(next) => {
                  setOrder(next)
                  setWorkspaceState(folder, { sort: next.field + '-' + next.direction })
                }}
              />
              <Tool label="刷新目录" icon={RefreshCw} size={15} onClick={props.refreshTree} />
              <Tool
                label="折叠全部"
                icon={ChevronsDownUp}
                size={16}
                onClick={() => {
                  selectDir('')
                  setFolders(new Set())
                }}
              />
            </div>
            {showFiles && (
              <TreeContext value={tree}>
                <Branch dir="" />
              </TreeContext>
            )}
          </>
        )}
      </div>
      {dragging && (
        <div ref={badge} className="move-badge" aria-hidden>
          {dragging.dir ? <FolderIcon size={15} /> : <FileIcon path={dragging.path} size={15} />}
          <span className="name">{base(dragging.path)}</span>
        </div>
      )}
      {/* Keep the drop zone mounted even if the mouse is released before the next paint. */}
      <div className={'side-bottom' + (showRoot ? ' drop-root' : '')} data-drop-dir="">
        {showRoot ? (
          <>
            <FolderInput size={16} /> 移到根目录
          </>
        ) : (
          <>
            <Tool label="设置" className="settings-button" icon={Settings2} onClick={props.openSettings}>
              设置
            </Tool>
            {props.showUpdate && (
              <Tool
                className="update-ready"
                label="新版已就绪"
                icon={ArrowUpCircle}
                onClick={props.showUpdate}
              />
            )}
          </>
        )}
      </div>
      {context && item && (
        <Menu at={context} close={() => setContext(undefined)}>
          {!item.dir && !item.link && (
            <>
              <button onClick={() => props.split(item.path, 'right')}>
                <PanelRight />
                在右侧分屏打开
              </button>
              <button onClick={() => props.split(item.path, 'bottom')}>
                <PanelBottom />
                在下方分屏打开
              </button>
              <hr />
            </>
          )}
          {item.dir ? (
            <>
              <button onClick={() => props.create(item.path, 'file')}>
                <FilePlus2 />
                在此新建笔记
              </button>
              <button onClick={() => props.create(item.path, 'folder')}>
                <FolderPlus />
                {item.path ? '新建子文件夹' : '新建文件夹'}
              </button>
              {folder.paste && (
                <button aria-label="粘贴文件" disabled={!canPaste} onClick={() => paste(item.path)}>
                  <ClipboardPaste />
                  粘贴文件<kbd>{shortcut('V')}</kbd>
                </button>
              )}
            </>
          ) : (
            <button onClick={() => props.star(item.path)}>
              <Star />
              {stars.includes(item.path) ? '取消收藏' : '收藏'}
            </button>
          )}
          {item.path && folder.rename && (
            <button onClick={() => props.create(parent(item.path), 'rename', item.path)}>
              <Pencil />
              重命名
            </button>
          )}
          {item.path && folder.manage && (
            <>
              {!item.dir && !item.link && (
                <button aria-label="复制文件" onClick={() => props.manage('copyFile', item)}>
                  <Files />
                  复制文件<kbd>{shortcut('C')}</kbd>
                </button>
              )}
              {!item.dir && (
                <button onClick={() => props.manage('duplicate', item)}>
                  <CopyPlus />
                  创建副本
                </button>
              )}
              <button onClick={() => props.manage('move', item)}>
                <FolderInput />
                移动到…
              </button>
              <button onClick={() => props.manage('copyPath', item)}>
                <Copy />
                复制路径
              </button>
            </>
          )}
          {folder.reveal && (
            <button onClick={() => folder.reveal?.(item.path)}>
              <ArrowUpRight />
              {revealLabel}
            </button>
          )}
          {item.path && folder.manage && (
            <>
              <hr />
              <button className="trash-item" onClick={() => props.manage('trash', item)}>
                <Trash2 />
                删除
              </button>
            </>
          )}
        </Menu>
      )}
    </aside>
  )
}
