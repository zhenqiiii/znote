import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, CheckCircle2, Download, LoaderCircle, RefreshCw, ShieldAlert } from 'lucide-react'
import { native } from './platform'
import { errorText } from './files'
import { Brand, Modal } from './ui'

type Settings = { automatic: boolean; version: string }
type Phase = 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'error'
type Status = { phase: Phase; latest?: string; error?: string }
const releases = 'https://github.com/zhenqiiii/znote/releases/latest'
const day = 24 * 60 * 60 * 1000
const key = 'znote:checkedUpdates'

function lastCheck() {
  try {
    return Number(localStorage.getItem(key)) || 0
  } catch {
    return 0
  }
}

export function useUpdates() {
  const [settings, setSettings] = useState<Settings>()
  const [open, show] = useState(false)
  const [changing, setChanging] = useState(false)
  const [status, setStatus] = useState<Status>({ phase: 'idle' })
  const [checked, setChecked] = useState(lastCheck)
  const sequence = useRef(0)
  const { phase, latest, error } = status
  const pending = phase === 'checking' || phase === 'downloading'
  const enabled = settings?.automatic ?? false

  useEffect(() => {
    if (!native) return
    void native
      .postMessage({ action: 'updateInfo' })
      .then((info) => {
        const settings = info as Settings | null
        if (typeof settings?.version === 'string' && typeof settings.automatic === 'boolean') {
          setSettings(settings)
        }
      })
      .catch(() => setStatus({ phase: 'error', error: '无法读取更新设置。' }))
    return () => {
      sequence.current++
    }
  }, [])

  function rememberTime() {
    const now = Date.now()
    setChecked(now)
    try {
      localStorage.setItem(key, String(now))
    } catch {
      // Retain the in-memory check time if web storage is unavailable.
    }
  }

  async function download(version: string) {
    const id = ++sequence.current
    setStatus({ phase: 'downloading', latest: version })
    try {
      await native!.postMessage({ action: 'downloadUpdate' })
      if (id !== sequence.current) return
      setStatus({ phase: 'ready', latest: version })
    } catch (e) {
      if (id === sequence.current) setStatus({ phase: 'error', error: errorText(e) })
    }
  }

  async function check(automatic: boolean) {
    if (!native) return
    const id = ++sequence.current
    setStatus({ phase: 'checking' })
    try {
      const version = (await native.postMessage({ action: 'checkUpdate' })) as string
      if (id !== sequence.current) return
      if (!version) {
        rememberTime()
        setStatus({ phase: 'current' })
      } else if (automatic) {
        await download(version)
      } else {
        setStatus({ phase: 'available', latest: version })
      }
    } catch (e) {
      if (id === sequence.current) setStatus({ phase: 'error', error: errorText(e) })
    }
  }

  useEffect(() => {
    if (!enabled || changing || pending || phase === 'ready') return
    const elapsed = Date.now() - checked
    const wait = phase === 'error' ? 60 * 60 * 1000 : elapsed < 0 ? 0 : day - elapsed
    const timer = window.setTimeout(() => void check(true), Math.max(2500, wait))
    return () => window.clearTimeout(timer)
  }, [enabled, changing, phase, pending, checked])

  async function toggle() {
    if (!settings || !native || changing) return
    setChanging(true)
    sequence.current++
    try {
      await native.postMessage({ action: 'setUpdates', enabled: !enabled })
      setSettings({ ...settings, automatic: !enabled })
      setStatus({ phase: 'idle' })
      if (!enabled) void check(true)
    } catch (e) {
      setStatus({ phase: 'error', error: errorText(e) })
    } finally {
      setChanging(false)
    }
  }

  async function install() {
    show(false)
    try {
      await native!.postMessage({ action: 'installUpdate' })
    } catch (e) {
      setStatus({ phase: 'error', error: errorText(e) })
      show(true)
    }
  }

  const message = {
    idle: enabled ? '已开启自动更新' : '自动更新已关闭',
    checking: '正在检查 GitHub 最新版本…',
    current: '已是最新版本',
    available: '发现新版本 v' + latest,
    downloading: '正在下载并校验 v' + latest + '…',
    ready: 'v' + latest + ' 已就绪',
    error: error || '检查更新失败。',
  }[phase]

  const dialog = open && settings && (
    <Modal title="软件更新" close={() => show(false)}>
      <div className="updates">
        <div className="version">
          <Brand />
          <div>
            <strong>Znote</strong>
            <small>当前版本 v{settings.version}</small>
          </div>
          <button onClick={() => void native?.postMessage({ action: 'link', url: releases })}>
            发布说明 <ArrowUpRight size={14} />
          </button>
        </div>
        <button
          className="auto-update"
          role="switch"
          aria-label="自动更新"
          aria-checked={enabled}
          onClick={toggle}
          disabled={changing}
        >
          自动更新
          <span />
        </button>
        <p>
          {enabled
            ? '每天检查一次 GitHub 正式版。有新版时自动下载，退出时先保存笔记，再安装。关闭开关会取消本次更新。'
            : '只在点击「检查更新」时查询 GitHub。发现新版后，你可以选择是否下载和安装。'}
        </p>
        <div className={'update-status ' + phase} role="status">
          {pending ? (
            <LoaderCircle className="spin" />
          ) : phase === 'error' ? (
            <ShieldAlert />
          ) : phase === 'ready' || phase === 'current' ? (
            <CheckCircle2 />
          ) : (
            <RefreshCw />
          )}
          <span>{message}</span>
        </div>
        {phase === 'ready' ? (
          <p>{enabled ? '可继续写笔记，正常退出时安装。' : '点击下方按钮安装。直接退出将取消本次下载。'}</p>
        ) : (
          checked > 0 &&
          phase !== 'available' &&
          !pending && (
            <small className="check-time">
              上次确认无更新
              <time>
                {new Date(checked).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}
              </time>
            </small>
          )
        )}
      </div>
      <footer>
        <button onClick={() => show(false)}>{phase === 'ready' ? '稍后' : '关闭'}</button>
        {phase === 'ready' ? (
          <button className="primary" onClick={install}>
            重启并更新
          </button>
        ) : phase === 'available' && latest ? (
          <button className="primary" onClick={() => download(latest)}>
            <Download size={15} />
            下载更新
          </button>
        ) : (
          <button className="primary" disabled={pending || changing} onClick={() => check(enabled)}>
            检查更新
          </button>
        )}
      </footer>
    </Modal>
  )

  return { dialog, open: settings ? () => show(true) : undefined, ready: phase === 'ready', pending }
}
