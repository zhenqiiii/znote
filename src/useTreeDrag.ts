import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { base, containsPath, parent, type DragPoint, type Entry, type Folder } from './files'

type Options = {
  scroll: RefObject<HTMLDivElement | null>
  expand: (dir: string) => void
  move?: (item: Entry, dir: string) => void
  dragFile?: Folder['dragFile']
  drop: (item: Entry, point: DragPoint) => void
  paste: (dir: string, ticket?: string) => void
}

// A captured pointer moves files within this tree. Only a release outside
// this window can request a copy in another Znote window.
export function useTreeDrag({ scroll, expand, move, dragFile, drop, paste }: Options) {
  const [dragging, setDragging] = useState<Entry>()
  const badge = useRef<HTMLDivElement>(null)
  const cancel = useRef<() => void>(undefined)
  useEffect(() => () => cancel.current?.(), [])
  const incoming = useRef({ expand, paste })
  incoming.current = { expand, paste }
  useEffect(() => {
    let target: HTMLElement | null = null
    const hint = document.createElement('div')
    hint.className = 'move-badge copy-badge'
    let timer = 0
    const clear = () => {
      clearTimeout(timer)
      target?.removeAttribute('data-copy-active')
      target = null
      hint.remove()
    }
    const receive = (event: Event) => {
      const { x, y, ticket } = (event as CustomEvent).detail
      const tree = scroll.current
      if (!tree || x == null || document.querySelector('dialog[open], .settings-page')) return clear()
      const at = document.elementFromPoint(x * innerWidth, y * innerHeight)
      const row = at?.closest<HTMLElement>('[data-drop-dir], [data-file-parent]')
      const dir = row?.dataset.dropDir ?? row?.dataset.fileParent ?? ''
      if (ticket) {
        clear()
        incoming.current.expand(dir)
        incoming.current.paste(dir, ticket)
        return
      }
      const next = row ?? tree.querySelector<HTMLElement>('.section-title[data-drop-dir]') ?? tree
      if (target !== next) {
        clear()
        target = next
        target.dataset.copyActive = ''
        if (dir) timer = window.setTimeout(() => incoming.current.expand(dir), 520)
        hint.textContent = '＋ 复制到' + (dir ? '「' + base(dir) + '」' : '根目录')
        document.body.append(hint)
      }
      const left = Math.max(4, Math.min(x * innerWidth + 14, innerWidth - hint.offsetWidth - 6))
      const top = y * innerHeight
      hint.style.transform =
        'translate3d(' + left + 'px,' + (top + 50 < innerHeight ? top + 12 : top - 42) + 'px,0)'
    }
    window.addEventListener('znote:fileDrag', receive)
    return () => {
      clear()
      window.removeEventListener('znote:fileDrag', receive)
    }
  }, [scroll])

  function start(event: ReactPointerEvent, item: Entry) {
    const tree = scroll.current
    if (
      !tree ||
      !move ||
      event.button !== 0 ||
      !event.isPrimary ||
      event.pointerType === 'touch' ||
      event.ctrlKey
    )
      return
    cancel.current?.()
    const { pointerId, clientX, clientY, buttons } = event
    const source = event.currentTarget
    const surface = tree.closest('.sidebar')
    if (!surface) return
    const controller = new AbortController()
    const options = { signal: controller.signal, capture: true }
    let x = clientX,
      y = clientY
    let active = false
    let frame = 0
    let lastTime = 0
    let hovered: HTMLElement | null = null
    let timer: number | undefined
    let outside = false
    const point = () => ({ x: x / innerWidth, y: y / innerHeight })
    const crossing = () =>
      dragFile && !item.dir && !item.link && (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight)
    function relay(phase: 'over' | 'leave') {
      outside = phase === 'over'
      void dragFile?.(phase, item.path, point()).catch(() => {})
    }

    function targetAtPointer() {
      const target = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop-dir]')
      if (!target || !surface?.contains(target)) return null
      const dir = target.dataset.dropDir!
      if (dir === parent(item.path) || (item.dir && containsPath(item.path, dir))) return null
      return target
    }

    function highlight() {
      const target = targetAtPointer()
      if (target !== hovered) {
        clearTimeout(timer)
        hovered?.removeAttribute('data-drop-active')
        hovered = target
        if (target) {
          target.setAttribute('data-drop-active', '')
          const dir = target.dataset.dropDir!
          if (dir) timer = window.setTimeout(() => expand(dir), 520)
        }
      }
    }

    function position() {
      const label = badge.current
      if (label) {
        const left = Math.max(4, Math.min(x + 13, innerWidth - label.offsetWidth - 6))
        const top = y + 48 < innerHeight ? y + 12 : y - 42
        label.style.transform = 'translate3d(' + left + 'px,' + top + 'px,0)'
      }
    }

    // Scroll at the same speed on 60 Hz and 120 Hz displays. Re-check the row
    // after each scroll, even when the pointer itself stays still.
    const track = (time: number) => {
      const rect = tree.getBoundingClientRect()
      const elapsed = Math.max(0, Math.min(time - lastTime, 32))
      lastTime = time
      if (x >= rect.left && x <= rect.right && y >= rect.top && y < rect.bottom) {
        const edge = 26
        if (y - rect.top < edge) tree.scrollTop -= ((edge - y + rect.top) * elapsed) / 50
        else if (rect.bottom - y < edge) tree.scrollTop += ((edge - rect.bottom + y) * elapsed) / 50
      }
      highlight()
      if (crossing()) {
        if (!outside || x !== lastX || y !== lastY) relay('over')
      } else if (outside) relay('leave')
      lastX = x
      lastY = y
      position()
      frame = requestAnimationFrame(track)
    }

    let lastX = x,
      lastY = y
    function finish() {
      if (outside) relay('leave')
      controller.abort()
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      hovered?.removeAttribute('data-drop-active')
      source.removeAttribute('data-drag-source')
      cancel.current = undefined
      if (active) setDragging(undefined)
    }

    cancel.current = finish
    window.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerId !== pointerId) return
        x = e.clientX
        y = e.clientY
        // Some macOS WebKit input sources report buttons=0 even on pointerdown.
        // Only use that bit to detect a missed release if we saw it set at press.
        if (buttons & 1 && !(e.buttons & 1)) return finish()
        if (active) {
          highlight()
          return
        }
        if (Math.hypot(x - clientX, y - clientY) < 5) return
        active = true
        // Capture on the container so release never activates the source button.
        if (e.buttons & 1) tree.setPointerCapture(pointerId)
        source.setAttribute('data-drag-source', '')
        expand('')
        setDragging(item)
        highlight()
        lastTime = performance.now()
        frame = requestAnimationFrame(track)
      },
      options,
    )
    window.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId !== pointerId) return
        x = e.clientX
        y = e.clientY
        const dir = active && e.button === 0 ? targetAtPointer()?.dataset.dropDir : undefined
        const copy = active && e.button === 0 && crossing()
        if (copy) outside = false
        finish()
        if (copy) drop(item, point())
        else if (dir !== undefined) {
          if (dir) expand(dir)
          move(item, dir)
        }
      },
      options,
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') finish()
      },
      options,
    )
    window.addEventListener('blur', finish, { signal: controller.signal })
    window.addEventListener('pointercancel', finish, options)
    tree.addEventListener('lostpointercapture', finish, { signal: controller.signal })
  }

  return { dragging, badge, start }
}
