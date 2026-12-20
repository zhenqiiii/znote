import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { containsPath, parent, type Entry } from './files'

type Options = {
  scroll: RefObject<HTMLDivElement | null>
  expand: (dir: string) => void
  move?: (item: Entry, dir: string) => void
}

// Keep sidebar moves local to this window. Dropping a file on the editor must
// never insert its name, import a second copy or trigger an external file drag.
export function useTreeDrag({ scroll, expand, move }: Options) {
  const [dragging, setDragging] = useState<Entry>()
  const badge = useRef<HTMLDivElement>(null)
  const cancel = useRef<() => void>(undefined)
  useEffect(() => () => cancel.current?.(), [])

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
      position()
      frame = requestAnimationFrame(track)
    }

    function finish() {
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
        finish()
        if (dir !== undefined) {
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
