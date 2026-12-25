import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Folder as FolderIcon,
  FolderOpen,
  Cloud,
  Download,
  Pencil,
  AppWindow,
  X,
} from 'lucide-react'
import type { Folder } from './files'
import { native, newWindowKeys, revealLabel, shortcut } from './platform'
import { preference, saveWorkspaceNames } from './preferences'
import { Brand, Menu, Modal } from './ui'

function directoryName(folder: Folder, path: string) {
  if (path === folder.id) return folder.name
  return path.split(path.startsWith('/') ? '/' : '\\').pop() || path
}

export function useWorkspaceNames() {
  const [names, setNames] = useState(() => preference('workspaceNames', {}))
  useEffect(() => {
    const update = (event: Event) => setNames((event as CustomEvent).detail.names)
    window.addEventListener('znote:spaces', update)
    return () => window.removeEventListener('znote:spaces', update)
  }, [])
  function label(folder: Folder, path = folder.id) {
    return names[path] || directoryName(folder, path)
  }
  async function rename(folder: Folder, path: string, name: string) {
    if (name === label(folder, path)) return
    const next = { ...names }
    if (name === directoryName(folder, path)) delete next[path]
    else next[path] = name
    await saveWorkspaceNames(next)
    setNames(next)
  }
  return { label, rename }
}

export type WorkspaceNames = ReturnType<typeof useWorkspaceNames>

function RenameWorkspace({
  folder,
  path,
  names,
  close,
}: {
  folder: Folder
  path: string
  names: WorkspaceNames
  close: () => void
}) {
  const original = directoryName(folder, path)
  const current = names.label(folder, path)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const save = async (name: string) => {
    if (saving) return
    if (!name) return setError('请填写空间名称。')
    setSaving(true)
    try {
      await names.rename(folder, path, name)
      close()
    } catch {
      setError('无法保存空间名称，请检查应用配置目录的写入权限。')
      setSaving(false)
    }
  }
  return (
    <Modal
      title="重命名笔记空间"
      close={() => {
        if (!saving) close()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void save(String(new FormData(event.currentTarget).get('name')).trim())
        }}
      >
        <p>只改显示名称，文件夹名不变。</p>
        <input
          name="name"
          aria-label="空间名称"
          defaultValue={current}
          autoComplete="off"
          disabled={saving}
          onChange={() => setError('')}
        />
        <p className="workspace-location" title={path} dir="rtl">
          <bdi dir="ltr">{native ? path : original}</bdi>
        </p>
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
        <footer>
          {current !== original && (
            <button type="button" className="left" disabled={saving} onClick={() => void save(original)}>
              恢复原名
            </button>
          )}
          <button type="button" disabled={saving} onClick={close}>
            取消
          </button>
          <button className="primary" disabled={saving}>
            保存
          </button>
        </footer>
      </form>
    </Modal>
  )
}

type Props = {
  folder: Folder
  names: WorkspaceNames
  pick: (sample?: boolean) => void
  newWindow?: (path?: string) => void
  sync?: () => void
  clone?: () => void
  reopen: (path: string) => void
  forget: (path: string) => void
  open: boolean
  toggle: () => void
  close: () => void
}

export function WorkspaceMenu({
  folder,
  names,
  pick,
  newWindow,
  sync,
  clone,
  reopen,
  forget,
  open,
  toggle,
  close,
}: Props) {
  const active = useRef<HTMLButtonElement>(null)
  const [editing, edit] = useState<string>()
  const name = folder.blank ? '笔记空间' : names.label(folder)
  useEffect(() => {
    if (open) active.current?.scrollIntoView({ block: 'nearest' })
  }, [open])
  return (
    <div className="vault pop">
      <button
        className="vault-btn"
        title={name}
        aria-expanded={open}
        onClick={toggle}
        onContextMenu={(e) => {
          if (sync) {
            e.preventDefault()
            if (!open) toggle()
          }
        }}
      >
        <Brand />
        <span className="name">{name}</span>
        <ChevronDown size={15} />
      </button>
      {open && (
        <Menu close={close} className="folder-picker">
          {!!folder.workspaces?.length && (
            <>
              <small>笔记空间</small>
              <div className="workspaces">
                {folder.workspaces.map((path) => {
                  const current = path === folder.id
                  return (
                    <div className="workspace" key={path}>
                      <button
                        className="workspace-open"
                        ref={current ? active : undefined}
                        title={path}
                        aria-current={current ? 'true' : undefined}
                        onClick={() => !current && reopen(path)}
                      >
                        {current ? <Check /> : <FolderIcon />}
                        <span>
                          <bdi>{names.label(folder, path)}</bdi>
                          <bdi className="workspace-path" dir="rtl">
                            <bdi dir="ltr">{path}</bdi>
                          </bdi>
                        </span>
                      </button>
                      {newWindow && !current && (
                        <button
                          className="workspace-action workspace-window"
                          title="在新窗口打开"
                          aria-label={'在新窗口打开 ' + path}
                          onClick={() => newWindow(path)}
                        >
                          <AppWindow />
                        </button>
                      )}
                      <button
                        className="workspace-action workspace-rename"
                        title="重命名笔记空间"
                        aria-label={'重命名笔记空间 ' + path}
                        onClick={() => edit(path)}
                      >
                        <Pencil />
                      </button>
                      {!current && (
                        <button
                          className="workspace-action workspace-remove"
                          title="移除笔记空间，保留文件"
                          aria-label={'从笔记空间中移除 ' + path}
                          onClick={(event) => {
                            event.stopPropagation()
                            forget(path)
                          }}
                        >
                          <X />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
              <hr />
            </>
          )}
          <small>打开空间</small>
          <button onClick={() => pick()} title={native ? '在当前窗口打开文件夹' : undefined}>
            <FolderOpen />
            打开文件夹…<kbd>{shortcut('O')}</kbd>
          </button>
          {newWindow && (
            <button onClick={() => newWindow()} aria-label="新建窗口">
              <AppWindow />
              新建窗口<kbd>{newWindowKeys}</kbd>
            </button>
          )}
          {clone && (
            <button className="clone-space" onClick={clone} title="填写仓库地址，选择本地保存位置">
              <Download />从 GitHub 克隆…
            </button>
          )}
          {!folder.sample && (
            <button onClick={() => pick(true)}>
              <BookOpen />
              打开示例笔记
            </button>
          )}
          {!folder.blank && (
            <>
              <hr />
              <small className="name" title={'当前空间 · ' + name}>
                当前空间 · {name}
              </small>
              {sync && (
                <button onClick={sync}>
                  <Cloud />
                  同步设置
                </button>
              )}
              {!folder.workspaces?.includes(folder.id) && (
                <button onClick={() => edit(folder.id)}>
                  <Pencil />
                  重命名笔记空间
                </button>
              )}
              {folder.reveal && (
                <button onClick={() => folder.reveal?.('')}>
                  <ArrowUpRight />
                  {revealLabel}
                </button>
              )}
            </>
          )}
        </Menu>
      )}
      {editing && (
        <RenameWorkspace folder={folder} names={names} path={editing} close={() => edit(undefined)} />
      )}
    </div>
  )
}
