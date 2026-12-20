import { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { attachmentDirectory, defaultLocation, folderPath, type AttachmentLocation } from './attachments'
import { join } from './files'

type Props = {
  workspace: string
  note: string
  current: AttachmentLocation
  save: (location: AttachmentLocation) => Promise<void>
}

function mode({ anchor, path }: AttachmentLocation) {
  if (anchor === 'workspace') return path ? 'shared' : 'root'
  return path ? 'nested' : 'same'
}

export function AttachmentSettings({ workspace, note, current, save }: Props) {
  const [choice, setChoice] = useState(mode(current))
  const [name, setName] = useState(current.path || defaultLocation.path)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const nested = choice === 'nested' || choice === 'shared'
  const anchor = choice === 'nested' || choice === 'same' ? 'note' : 'workspace'
  let location: AttachmentLocation | undefined
  let warning = ''
  try {
    const path = nested ? folderPath(name) : ''
    if (nested && !path) warning = '请填写文件夹名称。'
    else location = { anchor, path }
  } catch (e) {
    warning = (e as Error).message
  }
  const changed = location?.anchor !== current.anchor || location?.path !== current.path
  const submit = async () => {
    if (!location || saving || !changed) return
    setSaving(true)
    try {
      await save(location)
      setName(location.path || defaultLocation.path)
      setSaved(true)
      setError('')
    } catch {
      setError('无法保存附件设置，请检查应用配置目录的写入权限。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="attachment-settings"
      aria-label="附件存放位置"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="attachment-row">
        <label htmlFor="attachment-mode">附件存放位置</label>
        <select
          id="attachment-mode"
          aria-label="存放位置"
          value={choice}
          disabled={saving}
          onChange={(event) => {
            setChoice(event.target.value)
            setError('')
          }}
        >
          <option value="nested">笔记所在目录的子文件夹</option>
          <option value="same">与笔记放在一起</option>
          <option value="shared">空间内指定文件夹</option>
          <option value="root">空间根目录</option>
        </select>
      </div>
      {nested && (
        <div className="attachment-row">
          <label htmlFor="attachment-path">文件夹路径</label>
          <input
            id="attachment-path"
            aria-label="附件文件夹"
            value={name}
            disabled={saving}
            autoComplete="off"
            placeholder="文件夹路径，例如 资料/图片"
            onChange={(event) => {
              setName(event.target.value)
              setError('')
            }}
          />
        </div>
      )}
      {location && (
        <p className="attachment-preview">
          <FolderOpen size={15} />
          <span>{join(workspace, attachmentDirectory(note, location)).replace(/\/$/, '')}/</span>
        </p>
      )}
      {(warning || error) && (
        <p role="alert" className="warning">
          {warning || error}
        </p>
      )}
      <footer>
        <p role="status">{saved && !changed ? '已保存。' : ''}仅影响当前空间新插入的图片。</p>
        <button
          type="button"
          disabled={saving || (choice === 'nested' && name === defaultLocation.path)}
          onClick={() => {
            setChoice(mode(defaultLocation))
            setName(defaultLocation.path)
            setError('')
            setSaved(false)
          }}
        >
          恢复默认
        </button>
        <button className="primary" disabled={!location || saving || !changed}>
          {saving ? '保存中' : '保存'}
        </button>
      </footer>
    </form>
  )
}
