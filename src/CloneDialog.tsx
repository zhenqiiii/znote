import { useReducer, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { errorText, openClone, type Folder } from './files'
import { native } from './platform'
import { FileChange, SyncOptions } from './Sync'
import { Modal } from './ui'
import { defaults, type Plan } from './workspaceSync'

export function CloneDialog({
  token,
  activate,
  close,
}: {
  token: string
  activate: (load: () => Promise<Folder | null>) => Promise<void>
  close: () => void
}) {
  const [draft] = useState(() => ({ ...defaults }))
  const [, draw] = useReducer((v) => v + 1, 0)
  const [parent, select] = useState('')
  const [preview, review] = useState<Plan>()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const url = draft.url.trim().replace(/\/$/, '')
  const repo =
    /^(?:https:\/\/github\.com\/|git@github\.com:)[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/([a-zA-Z0-9_.-]{1,104})$/
      .exec(url)?.[1]
      .replace(/\.git$/, '')
  const destination =
    parent && repo ? parent.replace(/[\\/]$/, '') + (parent.startsWith('/') ? '/' : '\\') + repo : ''

  function cancel() {
    if (parent)
      void native!
        .postMessage({ action: 'clone', token, path: parent, sync: { op: 'cancel' } })
        .catch(() => {})
    close()
  }

  async function run(action: 'pick' | 'preview' | 'apply') {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      if (action === 'pick') {
        const path = await native!.postMessage({ action: 'clonePick', token })
        if (typeof path === 'string' && path) select(path)
        return
      }
      if (!repo || /^\.+$/.test(repo)) throw Error('请填写 GitHub 的 HTTPS 或 SSH 仓库地址。')
      draft.url = url
      draft.branch = draft.branch.trim()
      const sync = { op: action, config: draft, ...(preview && { ticket: preview.id }) }
      if (action === 'apply') {
        await activate(() => openClone(token, parent, sync))
        close()
      } else {
        const result = (await native!.postMessage({ action: 'clone', token, path: parent, sync })) as {
          plan?: Plan
        }
        if (!result?.plan) throw Error('无法获取文件清单，请重新预览。')
        review(result.plan)
      }
    } catch (e) {
      review(undefined)
      fail(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="从 GitHub 克隆" close={cancel} busy={busy}>
      <div className="sync-form clone-form">
        {preview ? (
          <>
            <p>
              {draft.url} · {draft.branch}
            </p>
            <p className="clone-path">将创建 {destination}</p>
            <p>
              共 {preview.changes.length} 个文件。
              {draft.paused ? '克隆后仅手动同步。' : '克隆后将自动同步此空间的修改，请确认仓库和分支。'}
            </p>
            <div className="sync-list">
              {preview.changes.map((c) => (
                <FileChange key={c.path} change={c} />
              ))}
            </div>
            <footer>
              <button disabled={busy} onClick={() => review(undefined)}>
                返回
              </button>
              <button className="primary" disabled={busy} onClick={() => void run('apply')}>
                {busy ? '正在克隆…' : '克隆并打开'}
              </button>
            </footer>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (parent) void run('preview')
            }}
          >
            <fieldset disabled={busy}>
              <label htmlFor="clone-url">GitHub 仓库地址</label>
              <input
                id="clone-url"
                autoComplete="off"
                spellCheck={false}
                required
                placeholder="https://github.com/用户名/仓库名.git"
                value={draft.url}
                onChange={(e) => {
                  draft.url = e.target.value
                  fail('')
                  draw()
                }}
              />
              <p>支持 HTTPS 和 SSH，请勿填写密码或令牌。</p>
              <label htmlFor="clone-parent">本地保存位置</label>
              <button type="button" id="clone-parent" onClick={() => void run('pick')}>
                <FolderOpen size={16} />
                <span title={parent}>{parent || '选择文件夹…'}</span>
                {parent && <b>更改</b>}
              </button>
              <p className="clone-path">
                {destination ? '将创建 ' + destination : 'Znote 会在所选位置新建与仓库同名的文件夹。'}
              </p>
              <details>
                <summary>
                  分支与同步设置{' '}
                  <small>
                    {draft.branch} · {draft.paused ? '仅手动' : '自动同步'}
                  </small>
                </summary>
                <SyncOptions draft={draft} draw={draw} />
              </details>
            </fieldset>
            {error && (
              <p role="alert" className="warning">
                {error}
              </p>
            )}
            <footer>
              <button type="button" disabled={busy} onClick={cancel}>
                取消
              </button>
              <button className="primary" disabled={busy || !parent || !url}>
                {busy ? '处理中…' : '预览克隆'}
              </button>
            </footer>
          </form>
        )}
      </div>
    </Modal>
  )
}
