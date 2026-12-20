import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '@tiptap/core'

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high))

// Anchor to the rendered selection, including wrapped lines. Keep the bar out of
// the scrolling editor so the first line can use the space above the paper.
export function SelectionBar({
  editor,
  children,
  reset,
}: {
  editor: Editor
  children: ReactNode
  reset: () => void
}) {
  const bar = useRef<HTMLDivElement>(null)
  const pressed = useRef<HTMLButtonElement | null>(null)
  const onHide = useRef(reset)
  onHide.current = reset
  useLayoutEffect(() => {
    const el = bar.current!
    const content = editor.view.dom
    const area = content.parentElement!
    let dragging = false,
      dismissed = false,
      frame = 0
    const hide = () => {
      if (el.dataset.open) {
        delete el.dataset.open
        onHide.current()
      }
    }
    const position = () => {
      frame = 0
      if (el.querySelector('dialog[open]')) return
      const selection = document.getSelection()
      if (
        editor.isDestroyed ||
        dismissed ||
        dragging ||
        !editor.isFocused ||
        editor.view.composing ||
        !selection?.rangeCount ||
        selection.isCollapsed ||
        editor.state.selection.empty ||
        !content.contains(selection.anchorNode) ||
        !content.contains(selection.focusNode) ||
        !selection.toString().trim()
      )
        return hide()
      const range = selection.getRangeAt(0)
      const box = range.getBoundingClientRect()
      const bounds = area.getBoundingClientRect()
      if (box.bottom <= bounds.top || box.top >= bounds.bottom || !box.width) return hide()

      const scale = Number(document.documentElement.style.zoom) || 1
      const width = el.offsetWidth * scale
      const height = el.offsetHeight * scale
      const anchor = box.left + box.width / 2
      const minX = Math.max(8, Math.min(bounds.left + 8, window.innerWidth - width - 8))
      const x = clamp(anchor - width / 2, minX, Math.min(window.innerWidth, bounds.right) - width - 8)
      const above = box.top - height - 10
      const below = box.bottom + 10
      const flip = above < 34 && below + height < bounds.bottom
      const y = Math.round(flip ? below : Math.max(34, above))
      el.style.left = Math.round(x / scale) + 'px'
      el.style.top = y / scale + 'px'
      el.style.setProperty('--tip', clamp(anchor - x, 16, width - 16) / scale + 'px')
      el.dataset.open = flip ? 'below' : 'above'
      // Keep open menus on the roomier side as the selection scrolls.
      const roomBelow = window.innerHeight - y - height
      el.classList.toggle('upward', y > roomBelow)
      el.style.setProperty('--menu-room', Math.max(y, roomBelow) + 'px')
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(position)
    }
    const changed = () => {
      dismissed = false
      schedule()
    }
    const down = (event: PointerEvent) => {
      if (el.contains(event.target as Node)) return
      dragging = true
      hide()
    }
    const up = () => {
      dragging = false
      schedule()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !el.querySelector('dialog[open]')) {
        dismissed = true
        hide()
      }
    }
    const resize = new ResizeObserver(schedule)
    resize.observe(area)
    resize.observe(content)
    resize.observe(el)
    // A short note fills the pane even when zoom moves the selected line.
    const zoom = new MutationObserver(schedule)
    zoom.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    editor.on('transaction', schedule)
    editor.on('selectionUpdate', changed)
    editor.on('focus', changed)
    editor.on('blur', schedule)
    document.addEventListener('selectionchange', schedule)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', up, true)
    document.addEventListener('keydown', key)
    area.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    schedule()
    return () => {
      resize.disconnect()
      zoom.disconnect()
      cancelAnimationFrame(frame)
      editor.off('transaction', schedule)
      editor.off('selectionUpdate', changed)
      editor.off('focus', changed)
      editor.off('blur', schedule)
      document.removeEventListener('selectionchange', schedule)
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('pointerup', up, true)
      document.removeEventListener('pointercancel', up, true)
      document.removeEventListener('keydown', key)
      area.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
    }
  }, [editor])
  return createPortal(
    <div
      className="formats"
      role="toolbar"
      ref={bar}
      aria-label="文本格式"
      onPointerDown={(event) => {
        pressed.current = null
        const target = event.target as Element
        if (event.button !== 0 || event.ctrlKey || event.pointerType === 'touch' || target.closest('dialog'))
          return
        const button = target.closest('button')
        if (!button || button.disabled) return
        // Apply before the selection or toolbar can move between press and release.
        event.preventDefault()
        pressed.current = button
        button.click()
      }}
      onClickCapture={(event) => {
        // Keyboard and programmatic clicks have detail 0. Only consume the matching mouse release.
        if (event.detail > 0 && pressed.current?.contains(event.target as Node)) {
          pressed.current = null
          event.preventDefault()
          event.stopPropagation()
        }
      }}
      onMouseDown={(e) => {
        if (!(e.target as Element).closest('dialog')) e.preventDefault()
      }}
    >
      {children}
    </div>,
    document.body,
  )
}
