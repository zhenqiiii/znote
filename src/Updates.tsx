import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpCircle,
  ArrowUpRight,
  CheckCircle2,
  Download,
  LoaderCircle,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
import { native } from './platform'
import { preference, setPreferences } from './preferences'
import { errorText } from './files'

type Settings = { automatic: boolean; version: string }
type Phase = 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'error'
type Status = { phase: Phase; latest?: string; error?: string }
const releases = 'https://github.com/zhenqiiii/znote/releases/latest'
const day = 24 * 60 * 60 * 1000

export function useUpdates() {
  const [settings, setSettings] = useState<Settings>()
  const [changing, setChanging] = useState(false)
  const [status, setStatus] = useState<Status>({ phase: 'idle' })
  const [checked, setChecked] = useState(() => preference('checkedUpdates', 0))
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
    setPreferences({ checkedUpdates: now })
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
    try {
      await native!.postMessage({ action: 'installUpdate' })
    } catch (e) {
      setStatus({ phase: 'error', error: errorText(e) })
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

  const section = native && (
    <section className="updates" aria-labelledby="updates-heading">
      <header>
        <h2 id="updates-heading">
          <ArrowUpCircle />
          软件更新
        </h2>
        {settings && <small>当前版本 v{settings.version}</small>}
        <button
          className="settings-link"
          onClick={() => void native?.postMessage({ action: 'link', url: releases })}
        >
          发布说明 <ArrowUpRight size={14} />
        </button>
      </header>
      {settings ? (
        <>
          <button
            className="settings-switch auto-update"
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
              ? '每天检查更新，有新版就下载。退出时先保存笔记，再安装。'
              : '点击「检查更新」后，可手动下载和安装新版。'}
          </p>
          <div className="update-actions">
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
              <button className="primary" onClick={install}>
                重启并更新
              </button>
            ) : phase === 'available' && latest ? (
              <button className="primary" onClick={() => download(latest)}>
                <Download size={15} />
                下载更新
              </button>
            ) : (
              <button disabled={pending || changing} onClick={() => check(enabled)}>
                检查更新
              </button>
            )}
          </div>
          {enabled && (pending || phase === 'ready') ? (
            <p>关闭自动更新会取消本次更新。</p>
          ) : phase === 'ready' ? (
            <p>点击「重启并更新」安装，直接退出将取消更新。</p>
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
        </>
      ) : (
        <p role="status">{error || '正在读取更新设置…'}</p>
      )}
    </section>
  )

  return { section, ready: phase === 'ready' }
}
