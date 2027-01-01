import { useEffect, useRef, type RefObject } from 'react'
import { external, isHtml, isNote, localPath } from './files'
import { native, webview } from './platform'
import type { Session } from './session'

// Coalesce bursts from atomic saves. Never replace a tab while a move is in progress.
export function useFiles(
  session: Session | undefined,
  lock: RefObject<boolean>,
  refresh: () => void,
  navigate: (p: string) => Promise<void>,
  notify: (text: string) => void,
) {
  const open = useRef(navigate)
  open.current = navigate
  useEffect(() => {
    if (!session) return
    const workspace = session
    let timer = 0,
      retry = 0,
      stopped = false,
      reading = false
    const queue: string[] = []
    const check = async () => {
      if (stopped) return
      const visible = workspace.layout.visible
      if (lock.current || reading || visible.some((doc) => doc.composing || doc.saving)) {
        changed()
        return
      }
      reading = true
      try {
        refresh()
        for (const tab of visible) if (tab.data.kind === 'text') await workspace.reload(tab)
      } finally {
        reading = false
      }
    }
    const changed = () => {
      clearTimeout(timer)
      timer = window.setTimeout(check, 280)
    }
    const poll = window.setInterval(() => {
      if (
        !native ||
        workspace.root.watching === false ||
        workspace.layout.visible.some((doc) => external(doc.path))
      )
        changed()
    }, 1800)
    const drain = async () => {
      if (!queue.length || stopped) return
      if (lock.current || document.querySelector('dialog[open]')) {
        clearTimeout(retry)
        retry = window.setTimeout(drain, 150)
        return
      }
      await open.current(queue.shift()!)
      if (queue.length) retry = window.setTimeout(drain, 30)
    }
    function receive(event: Event) {
      const paths = (event as CustomEvent<string[]>).detail
      queue.push(...paths.map((p) => localPath(workspace.root, p)))
      void drain()
    }
    function drop(e: DragEvent) {
      if (!e.dataTransfer) return
      const files = Array.from(e.dataTransfer.files).filter((f) => isNote(f.name) || isHtml(f.name))
      if (!files.length) return
      e.preventDefault()
      e.stopPropagation()
      if (webview?.postMessageWithAdditionalObjects)
        webview.postMessageWithAdditionalObjects({ action: 'drop', id: 0 }, files)
      else if (!native) notify('请用 Znote 桌面版直接打开本地文件。')
    }
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
    }
    window.addEventListener('znote:changed', changed)
    window.addEventListener('znote:open', receive)
    window.addEventListener('focus', changed)
    window.addEventListener('drop', drop, true)
    window.addEventListener('dragover', over, true)
    return () => {
      stopped = true
      clearTimeout(timer)
      clearTimeout(retry)
      clearInterval(poll)
      window.removeEventListener('znote:changed', changed)
      window.removeEventListener('znote:open', receive)
      window.removeEventListener('focus', changed)
      window.removeEventListener('drop', drop, true)
      window.removeEventListener('dragover', over, true)
    }
  }, [session, lock, refresh])
}
