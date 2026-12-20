import { native, revealLabel, shortcut } from './platform'
import { useEffect, useState, useRef, type MouseEvent, type RefObject } from 'react'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  File,
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  FileType,
  Folder as FolderIcon,
  FolderOpen,
  FolderPlus,
  Image,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  RefreshCw,
  Search,
  Settings2,
  Star,
  Table2,
  X,
  Eye,
  EyeOff,
  BookOpen,
  FileArchive,
  ArrowUpCircle,
  LoaderCircle,
} from 'lucide-react'
import { base, errorText, ext, isImage, isNote, parent, type Folder, type Entry } from './files'
import { Brand, Menu, Tool } from './ui'
import { FileOrderMenu, orderEntries, readOrder, type FileOrder } from './FileOrder'
import { setWorkspaceState, workspaceState } from './preferences'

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
}
type Props = {
  savedIn?: { dir: string }
  folder: Folder
  active: string
  refresh: number
  hidden: boolean
  defaultDir: string
  open: (path: string) => void
  pick: (sample?: boolean) => void
  reopen: (path: string) => void
  forget: (path: string) => void
  updates: { open?: () => void; ready: boolean; pending: boolean }
  collapse: () => void
  refreshTree: () => void
  star: (path: string) => void
  stars: string[]
  toggleHidden: () => void
  selectDir: (path: string) => void
  create: (dir: string, type: 'file' | 'folder' | 'rename', path?: string) => void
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

function Branch({ tree, dir }: { tree: Tree; dir: string }) {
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
        if (current) setItems(orderEntries(list, order))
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
  if (!items.length) return <div className="tree-message">空文件夹</div>
  return (
    <div className={dir ? 'branch' : 'root-files'}>
      {items.map((item) => {
        const { path, dir: isDir } = item
        const expanded = tree.folders.has(path)
        const Arrow = expanded ? ChevronDown : ChevronRight
        const Icon = expanded ? FolderOpen : FolderIcon
        return (
          <div key={path}>
            <div
              className={
                'row' + (path === tree.active ? ' current' : isDir && tree.target === path ? ' target' : '')
              }
            >
              <button
                className="file"
                title={path}
                aria-expanded={isDir ? expanded : undefined}
                aria-current={path === tree.active ? 'page' : undefined}
                onClick={() => (isDir ? tree.toggle(path) : tree.open(path))}
                onContextMenu={(e) => tree.context(e, item)}
              >
                {isDir ? (
                  <>
                    <Arrow size={13} className="arrow" />
                    <Icon className="folder-icon" size={17} />
                  </>
                ) : (
                  <FileIcon path={path} />
                )}
                <FileName path={path} dir={isDir} />
              </button>
              <button className="row-hit" aria-label={'操作 ' + path} onClick={(e) => tree.context(e, item)}>
                <MoreHorizontal size={15} />
              </button>
            </div>
            {isDir && expanded && <Branch tree={tree} dir={path} />}
          </div>
        )
      })}
    </div>
  )
}

function Matches({
  folder,
  query,
  hidden,
  choose,
}: {
  folder: Folder
  query: string
  hidden: boolean
  choose: (p: string) => void
}) {
  const [results, setResults] = useState<string[]>([])
  const [done, setDone] = useState(false)
  useEffect(() => {
    let stop = false
    setDone(false)
    const search = async () => {
      const queue = ['']
      const matches: string[] = []
      const q = query.trim().toLocaleLowerCase()
      for (let i = 0; i < queue.length && !stop && matches.length < 100; i++) {
        const rows = await folder.list(queue[i], hidden).catch(() => [])
        for (const { dir, path } of rows) {
          if (dir) {
            if (!['.git', 'node_modules', '.venv'].includes(base(path))) queue.push(path)
          } else if (path.toLocaleLowerCase().includes(q) && matches.length < 100) matches.push(path)
        }
        if (!stop && i % 15 === 0) setResults([...matches])
      }
      if (!stop) {
        setResults(matches)
        setDone(true)
      }
    }
    const timer = setTimeout(search, 120)
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [folder, query, hidden])
  return (
    <div className="matches">
      <small>
        {done ? (results.length === 100 ? '前 100 个结果' : results.length + ' 个结果') : '正在搜索…'}
      </small>
      {results.map((path) => (
        <button key={path} title={path} onClick={() => choose(path)}>
          <FileIcon path={path} />
          <div>
            <FileName path={path} />
            <small>{parent(path) || folder.name}</small>
          </div>
        </button>
      ))}
    </div>
  )
}

export function Sidebar(props: Props) {
  const { folder, active, refresh, hidden, defaultDir, search, stars, selectDir } = props
  const [folders, setFolders] = useState(new Set<string>())
  const [query, setQuery] = useState('')
  const [context, setContext] = useState<Context>()
  const [menu, setMenu] = useState('')
  const [order, setOrder] = useState(() => readOrder(workspaceState(folder).sort))
  const [showFiles, setShowFiles] = useState(true)
  const [showStars, setShowStars] = useState(true)
  const scroller = useRef<HTMLDivElement>(null)
  const activeWorkspace = useRef<HTMLButtonElement>(null)
  const target = defaultDir || parent(active)
  const close = () => setMenu('')
  function expand(path: string) {
    setFolders((old) => {
      const next = new Set(old)
      for (let p = path; p; p = parent(p)) next.add(p)
      return next
    })
    setQuery('')
    setShowFiles(true)
  }
  useEffect(() => {
    if (menu === 'vault') activeWorkspace.current?.scrollIntoView({ block: 'nearest' })
  }, [menu])
  useEffect(() => {
    if (active) expand(parent(active))
  }, [active])
  useEffect(() => {
    if (defaultDir) expand(defaultDir)
  }, [defaultDir])
  useEffect(() => {
    const container = scroller.current
    if (!container) return
    const move = () => container.querySelector('.current')?.scrollIntoView({ block: 'nearest' })
    const observer = new MutationObserver(move)
    observer.observe(container, { childList: true, subtree: true })
    move()
    const timer = setTimeout(() => observer.disconnect(), 600)
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [active])
  const tree: Tree = {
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
  const actions = (
    <>
      <button onClick={() => props.pick()} title={native ? '打开文件夹并添加为笔记空间' : undefined}>
        <FolderOpen />
        打开文件夹…<kbd>{shortcut('O')}</kbd>
      </button>
      {!folder.sample && (
        <button onClick={() => props.pick(true)}>
          <BookOpen />
          打开示例笔记
        </button>
      )}
      {folder.reveal && (
        <button onClick={() => folder.reveal?.('')}>
          <ArrowUpRight />
          {revealLabel}
        </button>
      )}
    </>
  )
  return (
    <aside className="sidebar">
      <div className="side-top" data-drag>
        <div className="vault pop">
          <button
            className="vault-btn"
            title={folder.name}
            onClick={() => setMenu(menu === 'vault' ? '' : 'vault')}
          >
            <Brand />
            <span className="name">{folder.name}</span>
            <ChevronDown size={15} />
          </button>
          {menu === 'vault' && (
            <Menu close={close} className="folder-picker">
              {actions}
              {!!folder.workspaces?.length && (
                <>
                  <hr />
                  <small>笔记空间</small>
                  <div className="workspaces">
                    {folder.workspaces.map((path) => {
                      const name = path.split(/[\\/]/).pop() || path
                      const current = path === folder.id
                      return (
                        <div className="workspace" key={path}>
                          <button
                            className="workspace-open"
                            ref={current ? activeWorkspace : undefined}
                            title={path}
                            aria-current={current ? 'true' : undefined}
                            onClick={() => !current && props.reopen(path)}
                          >
                            {current ? <Check /> : <FolderIcon />}
                            <span>
                              <bdi>{name}</bdi>
                              <bdi className="workspace-path" dir="rtl">
                                <bdi dir="ltr">{path}</bdi>
                              </bdi>
                            </span>
                          </button>
                          {!current && (
                            <button
                              className="workspace-remove"
                              title="移除笔记空间，保留文件"
                              aria-label={'从笔记空间中移除 ' + path}
                              onClick={(event) => {
                                event.stopPropagation()
                                props.forget(path)
                              }}
                            >
                              <X />
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </>
              )}
            </Menu>
          )}
        </div>
        <Tool label="收起侧边栏" icon={PanelLeft} onClick={props.collapse} size={18} />
      </div>
      <div className="search">
        <Search size={16} />
        <input
          aria-label="搜索文件"
          placeholder="搜索文件"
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
          <kbd>{shortcut('P')}</kbd>
        )}
      </div>
      <div
        className="tree-scroll"
        ref={scroller}
        onScroll={() => {
          if (menu === 'order') close()
        }}
      >
        {query.trim() ? (
          <Matches
            folder={folder}
            query={query}
            hidden={hidden}
            choose={(path) => {
              setQuery('')
              props.open(path)
            }}
          />
        ) : (
          <>
            {stars.length > 0 && (
              <div className="favorites">
                <div className="section-title">
                  <button onClick={() => setShowStars(!showStars)} aria-expanded={showStars}>
                    {showStars ? <ChevronDown /> : <ChevronRight />}收藏
                  </button>
                </div>
                {showStars &&
                  stars.map((path) => (
                    <div className={'row' + (active === path ? ' star-current' : '')} key={path}>
                      <button
                        className="file"
                        title={path}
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
            <div className="section-title">
              <button onClick={() => setShowFiles(!showFiles)} aria-expanded={showFiles}>
                {showFiles ? <ChevronDown /> : <ChevronRight />}文件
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
            {showFiles && <Branch tree={tree} dir="" />}
          </>
        )}
      </div>
      <div className="side-bottom">
        <div className="pop">
          <Tool
            label="设置"
            className="settings-button"
            icon={Settings2}
            on={menu === 'prefs'}
            onClick={() => setMenu(menu === 'prefs' ? '' : 'prefs')}
          >
            设置
          </Tool>
          {menu === 'prefs' && (
            <Menu close={close} className="up">
              <button onClick={props.refreshTree}>
                <RefreshCw />
                刷新目录
              </button>
              <button onClick={props.toggleHidden}>
                {hidden ? <EyeOff /> : <Eye />}显示隐藏文件{hidden && <Check className="tail" />}
              </button>
              {props.updates.open && (
                <>
                  <hr />
                  <button onClick={props.updates.open}>
                    <ArrowUpCircle />
                    软件更新
                    {props.updates.ready && <span className="tail green">已就绪</span>}
                    {props.updates.pending && <LoaderCircle className="tail spin" />}
                  </button>
                </>
              )}
              {!native && <small>浏览器预览版</small>}
            </Menu>
          )}
        </div>
        {props.updates.ready && (
          <Tool
            className="update-ready"
            label="新版已就绪"
            icon={ArrowUpCircle}
            onClick={props.updates.open}
          />
        )}
      </div>
      {context && item && (
        <Menu at={context} close={() => setContext(undefined)}>
          {item.dir ? (
            <>
              <button onClick={() => props.create(item.path, 'file')}>
                <FilePlus2 />
                在此新建笔记
              </button>
              <button onClick={() => props.create(item.path, 'folder')}>
                <FolderPlus />
                新建子文件夹
              </button>
            </>
          ) : (
            <button onClick={() => props.star(item.path)}>
              <Star />
              {stars.includes(item.path) ? '取消收藏' : '收藏'}
            </button>
          )}
          {folder.rename && (
            <button onClick={() => props.create(parent(item.path), 'rename', item.path)}>
              <Pencil />
              重命名
            </button>
          )}
          {folder.reveal && (
            <button onClick={() => folder.reveal?.(item.path)}>
              <ArrowUpRight />
              {revealLabel}
            </button>
          )}
        </Menu>
      )}
    </aside>
  )
}
