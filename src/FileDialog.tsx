import { useEffect, useState } from 'react'
import { ArrowUp, ChevronRight, Folder as FolderIcon } from 'lucide-react'
import { base, containsPath, errorText, join, parent, type Entry, type Folder } from './files'
import { orderEntries } from './FileOrder'
import { trashName } from './platform'
import { Modal, Tool } from './ui'

export type FilePrompt = { action: 'trash' | 'move'; item: Entry }

type Props = FilePrompt & {
  folder: Folder
  rootName: string
  hidden: boolean
  busy: boolean
  error: string
  close: () => void
  confirm: (destination?: string) => void
  resetError: () => void
}

export function FileDialog({
  action,
  item,
  folder,
  rootName,
  hidden,
  busy,
  error,
  close,
  confirm,
  resetError,
}: Props) {
  const [dir, browse] = useState('')
  const [children, setChildren] = useState<Entry[]>()
  const [readError, setReadError] = useState('')
  const moving = action === 'move'
  const kind = item.dir ? '文件夹' : '文件'
  const title = moving ? '移动' + kind : '删除' + kind + '？'
  const current = dir === parent(item.path)
  const location = dir ? join(rootName, dir) : rootName
  const enter = (path: string) => {
    resetError()
    setReadError('')
    setChildren(undefined)
    browse(path)
  }
  useEffect(() => {
    if (!moving) return
    let live = true
    folder
      .list(dir, hidden)
      .then((entries) => {
        if (!live) return
        const dirs = entries.filter((e) => e.dir && !containsPath(item.path, e.path))
        setChildren(orderEntries(dirs, { field: 'name', direction: 'asc' }))
      })
      .catch((e) => {
        if (live) setReadError(errorText(e))
      })
    return () => {
      live = false
    }
  }, [moving, dir, folder, hidden, item.path])

  return (
    <Modal title={title} close={close} busy={busy}>
      <p className="item-path">
        <bdi>{join(rootName, item.path)}</bdi>
      </p>
      {moving ? (
        <>
          <div className="destinations">
            <div className="destination-bar">
              <Tool
                label="上一级"
                icon={ArrowUp}
                size={15}
                disabled={!dir || busy}
                onClick={() => enter(parent(dir))}
              />
              <span className="destination-path" title={location}>
                <bdi dir="ltr">{location}</bdi>
              </span>
              {current && <small>原位置</small>}
            </div>
            <div className="destination-list" key={dir}>
              {children?.map(({ path }) => (
                <button key={path} disabled={busy} onClick={() => enter(path)} title={path}>
                  <FolderIcon size={16} />
                  <span className="name">{base(path)}</span>
                  <ChevronRight size={14} />
                </button>
              ))}
              {!children?.length && <p>{readError || (children ? '没有子文件夹' : '正在读取…')}</p>}
            </div>
          </div>
          <p>移动后，笔记中的相对链接可能需要手动调整。</p>
        </>
      ) : (
        <p>
          {item.dir ? '文件夹和其中的所有内容' : '该文件'}将移到{trashName}，可从那里恢复。
        </p>
      )}
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      <footer>
        <button disabled={busy} onClick={close}>
          取消
        </button>
        {moving ? (
          <button
            className="primary"
            disabled={busy || current || !children}
            onClick={() => confirm(join(dir, base(item.path)))}
          >
            移到这里
          </button>
        ) : (
          <button className="danger" disabled={busy} onClick={() => confirm()}>
            移到{trashName}
          </button>
        )}
      </footer>
    </Modal>
  )
}
