interface Bridge {
  postMessage(request: Record<string, unknown>): Promise<unknown>
}
interface WindowsView {
  postMessageWithAdditionalObjects?(request: Record<string, unknown>, files: File[]): void
  postMessage(request: Record<string, unknown>): void
  addEventListener(event: 'message', receive: (event: MessageEvent) => void): void
}

function windowsBridge(view: WindowsView): Bridge {
  let sequence = 0
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>()
  view.addEventListener('message', async ({ data }) => {
    if (data.command === 'spaces' || data.command === 'fileDrag' || data.command === 'accent') {
      window.dispatchEvent(new CustomEvent('znote:' + data.command, { detail: data.detail }))
      return
    }
    if (data.command === 'changed' || data.command === 'open' || data.command === 'wake') {
      window.dispatchEvent(new CustomEvent('znote:' + data.command, { detail: data.paths }))
      return
    }
    if (data.command === 'close') {
      const saved = (await window.znoteClose?.().catch(() => false)) ?? true
      view.postMessage({ id: 0, action: 'closed', saved })
      return
    }
    const request = pending.get(data.id)
    if (!request) return
    pending.delete(data.id)
    if (data.error) request.reject(new Error(data.error))
    else request.resolve(data.value)
  })
  return {
    postMessage(message) {
      return new Promise((resolve, reject) => {
        const id = ++sequence
        pending.set(id, { resolve, reject })
        try {
          view.postMessage({ ...message, id })
        } catch (e) {
          pending.delete(id)
          reject(e)
        }
      })
    },
  }
}

export const webview = (window as Window & { chrome?: { webview?: WindowsView } }).chrome?.webview
export const macHost = window.webkit?.messageHandlers?.znote
export const native: Bridge | undefined = macHost ?? (webview ? windowsBridge(webview) : undefined)
const apple = !!macHost || (!webview && /mac/i.test(navigator.platform))
export const modifier = apple ? '⌘' : 'Ctrl'
export const shortcut = (key: string) => (apple ? '⌘' : 'Ctrl+') + key
export const redoKeys = apple ? '⇧ ⌘ Z' : 'Ctrl+Shift+Z'
export const newWindowKeys = apple ? '⇧ ⌘ N' : 'Ctrl+Shift+N'
export const revealLabel = apple ? '在访达中显示' : '在文件资源管理器中显示'
export const trashName = apple ? '废纸篓' : '回收站'
