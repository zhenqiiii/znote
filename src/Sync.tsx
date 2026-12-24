import { useReducer, useState } from 'react'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  CircleAlert,
  Clock3,
  Cloud,
  CloudCheck,
  CloudOff,
  CloudUpload,
  GitMerge,
  Pause,
  Play,
  RefreshCw,
  Settings2,
  Trash2,
} from 'lucide-react'
import { Menu, Modal, Tool } from './ui'
import type { WorkspaceSync, Choice, Change } from './workspaceSync'

const labels = {
  upload: '上传',
  download: '下载',
  merge: '合并',
  deleteLocal: '从本地删除',
  deleteRemote: '从仓库删除',
  conflict: '请确认',
}
const icons = {
  upload: ArrowUpFromLine,
  download: ArrowDownToLine,
  merge: GitMerge,
  deleteLocal: Trash2,
  deleteRemote: Trash2,
  conflict: CircleAlert,
}

function timestamp(time: number) {
  return new Date(time).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function status(s: WorkspaceSync) {
  if (s.state.last) return s.label + ' · ' + timestamp(s.state.last)
  if (s.error && s.state.head && s.pending) return '同步未完成 · 本地修改已保存'
  return s.label
}

export function SyncIndicator({ sync: s }: { sync: WorkspaceSync }) {
  const [menu, toggle] = useState(false)
  const c = s.state.config
  if (!c) return null
  const info = status(s)
  const icon = s.busy
    ? RefreshCw
    : s.review || s.error
      ? CircleAlert
      : c.paused
        ? CloudOff
        : s.pending
          ? CloudUpload
          : CloudCheck
  return (
    <div className="pop sync-button">
      <Tool
        label={'GitHub 同步 · ' + info}
        size={16}
        icon={icon}
        on={menu}
        onClick={() => toggle(!menu)}
        className={s.busy ? 'sync-spin' : s.review ? 'amber' : s.error ? 'red' : ''}
      />
      {menu && (
        <Menu at="trigger" close={() => toggle(false)} className="sync-menu">
          <small>{info}</small>
          {s.error && <p className="warning">{s.error}</p>}
          <button disabled={s.busy} onClick={() => s.manual()}>
            <RefreshCw />
            {s.review ? '查看待确认的文件' : '立即同步'}
          </button>
          <button onClick={() => s.show('log')}>
            <Clock3 />
            同步记录
          </button>
          <hr />
          <button disabled={s.busy} onClick={() => void s.save({ ...c, paused: !c.paused })}>
            {c.paused ? <Play /> : <Pause />}
            {c.paused ? '恢复自动同步' : '暂停自动同步'}
          </button>
          <button disabled={s.busy} onClick={() => s.open()}>
            <Settings2 />
            同步设置
          </button>
        </Menu>
      )}
    </div>
  )
}

function FileChange({ s, change: c }: { s: WorkspaceSync; change: Change }) {
  const Icon = icons[c.kind]
  return (
    <div className="sync-file">
      <div className={c.kind === 'conflict' ? 'amber' : c.kind.startsWith('delete') ? 'red' : ''}>
        <Icon size={15} />
        <span>{c.path}</span>
        <small>{labels[c.kind]}</small>
      </div>
      {c.kind === 'conflict' && (
        <>
          <div className="sync-diff">
            <div>
              <small>这台电脑</small>
              <pre>{c.local}</pre>
            </div>
            <div>
              <small>GitHub 仓库</small>
              <pre>{c.remote}</pre>
            </div>
          </div>
          <select
            aria-label={'解决冲突 ' + c.path}
            defaultValue={s.choices[c.path]}
            disabled={s.busy}
            onChange={(e) => (s.choices[c.path] = e.target.value as Choice)}
          >
            <option value="both">保留两边的内容（推荐）</option>
            <option value="local">采用本地版本</option>
            <option value="remote">采用仓库版本</option>
          </select>
        </>
      )}
    </div>
  )
}

export function SyncDialog({ sync: s, name }: { sync: WorkspaceSync; name: string }) {
  const [, draw] = useReducer((v) => v + 1, 0)
  const draft = s.draft
  const close = () => s.close()
  if (!s.mode) return null
  const mode = s.mode
  const title =
    mode === 'log'
      ? '同步记录'
      : mode === 'review'
        ? '确认同步内容'
        : mode === 'disconnect'
          ? '断开同步？'
          : s.cloning && !s.enabled
            ? '从 GitHub 克隆'
            : 'GitHub 同步'
  const preview = s.review
  return (
    <Modal key={mode} title={title} close={close} busy={s.busy}>
      <div className="sync-form">
        <p className="sync-location">
          <Cloud size={15} />
          {name}
        </p>
        {mode === 'disconnect' ? (
          <>
            <p>只移除这个空间的同步设置和记录。本地文件、Git 历史和 GitHub 仓库都会保留。</p>
            <footer>
              <button onClick={() => s.back()}>取消</button>
              <button className="danger" disabled={s.busy} onClick={() => void s.disconnect()}>
                断开同步
              </button>
            </footer>
          </>
        ) : mode === 'log' ? (
          <>
            <div className="sync-list">
              {!s.state.log?.length && <p>还没有同步记录。</p>}
              {s.state.log?.map((entry, i) => (
                <div className="sync-log" key={i}>
                  {entry.text}
                  <small>{timestamp(entry.at)}</small>
                </div>
              ))}
            </div>
            <footer>
              <button onClick={close}>关闭</button>
            </footer>
          </>
        ) : mode === 'review' && preview ? (
          <>
            <p>
              {draft.url} · {draft.branch}
            </p>
            {preview.history > 0 && (
              <p className="warning">
                本地有 {preview.history} 条尚未推送的历史提交。确认后会上传完整历史，包括以前删除的内容。
              </p>
            )}
            <p>
              {preview.changes.length
                ? '共 ' + preview.changes.length + ' 个文件。请检查上传、下载和删除的内容。'
                : '两端文件一致。'}
            </p>
            {!!preview.changes.length && (
              <div className="sync-list">
                {preview.changes.map((c) => (
                  <FileChange key={c.path} s={s} change={c} />
                ))}
              </div>
            )}
            {!s.enabled && <p>请确认这是你的私有仓库。后续会同步这个空间的新文件和删除操作。</p>}
            <footer>
              <button disabled={s.busy} onClick={() => s.back()}>
                返回设置
              </button>
              <button className="primary" disabled={s.busy} onClick={() => void s.confirm()}>
                {s.busy ? '同步中…' : s.enabled ? '确认并同步' : '确认连接并同步'}
              </button>
            </footer>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!s.busy) void (s.enabled ? s.save(draft) : s.preview())
            }}
          >
            <fieldset disabled={s.busy}>
              <div className="sync-address">
                <label htmlFor="sync-url">GitHub 仓库地址</label>
                {s.enabled && (
                  <button
                    type="button"
                    title="验证后切换这台电脑的连接方式，仓库和分支不变"
                    onClick={() => void s.switchProtocol()}
                  >
                    {draft.url.startsWith('https://') ? '切换到 SSH' : '切换到 HTTPS'}
                  </button>
                )}
              </div>
              <input
                id="sync-url"
                aria-label="GitHub 仓库地址"
                autoComplete="off"
                placeholder="https://github.com/用户名/笔记仓库.git"
                value={draft.url}
                readOnly={s.enabled}
                required
                onChange={(e) => {
                  draft.url = e.target.value
                  draw()
                }}
              />
              {!s.enabled && <p>推荐私有仓库。支持 HTTPS 和 SSH，请勿填写密码或令牌。</p>}
              <div className="sync-row">
                <label>
                  分支
                  <input
                    readOnly={s.enabled}
                    required
                    aria-label="同步分支"
                    value={draft.branch}
                    onChange={(e) => {
                      draft.branch = e.target.value
                      draw()
                    }}
                  />
                </label>
                <label>
                  自动同步
                  <select
                    aria-label="自动同步"
                    value={draft.paused ? 'off' : 'on'}
                    onChange={(e) => {
                      draft.paused = e.target.value === 'off'
                      draw()
                    }}
                  >
                    <option value="on">开启</option>
                    <option value="off">仅手动</option>
                  </select>
                </label>
              </div>
              {!draft.paused && (
                <>
                  <div className="sync-row">
                    <label>
                      停止编辑后
                      <select
                        aria-label="停止编辑后"
                        value={draft.idle}
                        onChange={(e) => {
                          draft.idle = Number(e.target.value)
                          draw()
                        }}
                      >
                        {[1, 3, 5, 10, 15, 30, 60].map((n) => (
                          <option key={n} value={n}>
                            {n} 分钟
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      定时检查
                      <select
                        aria-label="定时检查"
                        value={draft.interval}
                        onChange={(e) => {
                          draft.interval = Number(e.target.value)
                          draw()
                        }}
                      >
                        {[5, 10, 15, 30, 60, 120].map((n) => (
                          <option key={n} value={n}>
                            {n} 分钟
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <p>
                    停笔 {draft.idle} 分钟且有修改时同步。每次同步成功后，重新计时 {draft.interval} 分钟。
                  </p>
                </>
              )}
              {s.enabled ? (
                <p>{status(s)}</p>
              ) : (
                <p>
                  {s.cloning ? '请使用空目录。' : ''}预览会初始化或读取本地 Git，确认前不会上传或改写笔记。
                </p>
              )}
            </fieldset>
            <footer>
              {s.enabled && (
                <button type="button" className="left" disabled={s.busy} onClick={() => s.show('disconnect')}>
                  断开同步
                </button>
              )}
              {s.enabled ? (
                <button type="button" disabled={s.busy} onClick={() => s.manual()}>
                  立即同步
                </button>
              ) : (
                <button type="button" disabled={s.busy} onClick={close}>
                  取消
                </button>
              )}
              <button className="primary" disabled={s.busy}>
                {s.busy ? '处理中…' : s.enabled ? '保存设置' : '预览同步'}
              </button>
            </footer>
          </form>
        )}
        {s.error && (
          <p role="alert" className="warning">
            {s.error}
          </p>
        )}
      </div>
    </Modal>
  )
}
