import type { Editor } from '@tiptap/core'
import { Selection } from '@tiptap/pm/state'
import { EditorView } from '@codemirror/view'
import { NoteLexer } from './noteLexer'
import { splitNote } from './markdown'
import { isDiagram } from './diagrams'
import { macHost } from './platform'
import { isHtml } from './files'
import type { LocalDoc, Mode } from './document'

export type View = {
  area: HTMLElement
  rich?: Editor
  preview?: HTMLElement
  source?: EditorView
  mode: Mode
}

// Keep the native wheel handler confined to the note, including after a
// sidebar resize or zoom. Scrolling itself sends no geometry updates.
const viewports = new Set<HTMLElement>()
function sendViewports() {
  const rects = Array.from(viewports, (el) => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return [x, y, width, height]
  })
  void macHost?.postMessage({ action: 'noteViewport', rect: rects[0] ?? [], rects })
}
const observer = macHost && new ResizeObserver(sendViewports)
function reportViewport(area: HTMLElement) {
  if (!observer) return
  viewports.add(area)
  observer.observe(area)
  return () => {
    observer.unobserve(area)
    viewports.delete(area)
    sendViewports()
  }
}

// Top-level Markdown blocks correspond to the top-level nodes in both rendered views.
// Keep the exact pixel offset as well, especially for long tables and code blocks.
function offsets(text: string) {
  const { body, header } = splitNote(text)
  let offset = header.length
  const result: number[] = []
  for (const token of new NoteLexer().lex(body)) {
    if (token.type !== 'space' && token.type !== 'def') result.push(offset)
    offset += token.raw.length
  }
  return result
}

export function restoreRichFocus(editor?: Editor | null) {
  // Restoring a saved caret inside a diagram must not open its source.
  if (editor && !isDiagram(editor.state.selection.$head.parent)) editor.view.focus()
}

export function trackPosition(doc: LocalDoc, view: View, remember: () => void, active: boolean) {
  const { area, rich, source, mode } = view
  const box = source?.scrollDOM ?? area
  const paper = rich?.view.dom ?? view.preview ?? area
  const previous = doc.position
  let timer: number | undefined
  let frame = 0
  // Stop watching for user input as soon as it takes precedence over restoration.
  const restoreEvents = new AbortController()
  const { signal } = restoreEvents
  const capture = (nextMode?: Mode) => {
    // During cleanup React may have already applied the incoming mode's CSS.
    if (doc.mode !== mode || !area.isConnected || !area.clientHeight) return
    let block = 0
    let blockTop: number | undefined
    if (source) {
      const top = source.lineBlockAtHeight(Math.max(0, box.scrollTop)).from
      block = top
    } else {
      const top = area.getBoundingClientRect().top
      const children = paper.children
      let high = children.length
      while (block < high) {
        const mid = (block + high) >>> 1
        if (children[mid].getBoundingClientRect().bottom < top + 8) block = mid + 1
        else high = mid
      }
      // A single block (such as a long list) can span several screens.
      if (nextMode && nextMode !== 'source' && children[block])
        blockTop = children[block].getBoundingClientRect().top - top
    }
    const cursor =
      source?.state.selection.main.head ?? rich?.state.selection.head ?? doc.position?.cursor ?? 0
    doc.position = { mode, scroll: box.scrollTop, cursor, block, blockTop }
  }
  doc.capture = capture
  const changed = () => {
    if (!signal.aborted) return
    clearTimeout(timer)
    // Session.remember captures the active tab before persisting its position.
    timer = window.setTimeout(remember, 350)
  }
  const stopRestore = () => {
    restoreEvents.abort()
  }
  const restore = () => {
    if (!previous || signal.aborted || doc.capture !== capture) return
    const same = mode === previous.mode
    let block = previous.block
    const html = isHtml(doc.path)
    if (!same && !html && previous.mode === 'source') {
      block = Math.max(
        0,
        offsets(doc.text).findLastIndex((offset) => offset <= previous.block),
      )
    }
    if (source) {
      const point = same || html ? previous.cursor : (offsets(doc.text)[block] ?? 0)
      const anchor = Math.max(0, Math.min(point, source.state.doc.length))
      source.dispatch({
        selection: { anchor },
        effects: same ? [] : [EditorView.scrollIntoView(anchor, { y: 'start' })],
      })
    } else if (rich) {
      let point = previous.cursor
      if (!same && previous.mode === 'source') {
        const target = paper.children[block]
        point = target ? rich.view.posAtDOM(target, 0) : 1
      }
      const pos = rich.state.doc.resolve(Math.max(0, Math.min(point, rich.state.doc.content.size)))
      rich.view.dispatch(rich.state.tr.setSelection(Selection.near(pos)))
    }
    const scroll = () => {
      if (signal.aborted) return
      if (same) box.scrollTop = previous.scroll
      else if (!source) {
        const target = paper.children[block]
        if (target && (block || previous.blockTop != null)) {
          const top = target.getBoundingClientRect().top - area.getBoundingClientRect().top
          const scale = Number(document.documentElement.style.zoom) || 1
          box.scrollTop += (top - (previous.blockTop ?? 8)) / scale
        } else box.scrollTop = previous.mode === 'source' ? 0 : previous.scroll
      }
    }
    scroll()
    if (source) frame = requestAnimationFrame(scroll)
    const images = Array.from(paper.querySelectorAll('img'))
    for (const img of images) img.addEventListener('load', scroll, { once: true, signal })
  }
  if (previous) restore()
  if (active && (doc.focus || !doc.text)) {
    restoreRichFocus(rich)
    source?.focus()
    doc.focus = false
  }
  if (previous) {
    for (const event of ['pointerdown', 'wheel', 'keydown', 'touchstart'])
      window.addEventListener(event, stopRestore, { capture: true, passive: true, signal })
  } else stopRestore()
  const scrollEvent = 'onscrollend' in box ? 'scrollend' : 'scroll'
  box.addEventListener(scrollEvent, changed, { passive: true })
  const selected = () => {
    if (area.contains(document.activeElement)) changed()
  }
  document.addEventListener('selectionchange', selected)
  const end =
    previous &&
    window.setTimeout(() => {
      if (signal.aborted) return
      stopRestore()
      changed()
    }, 900)
  const stopReporting = reportViewport(area)
  return () => {
    stopReporting?.()
    capture()
    clearTimeout(timer)
    clearTimeout(end)
    cancelAnimationFrame(frame)
    stopRestore()
    box.removeEventListener(scrollEvent, changed)
    document.removeEventListener('selectionchange', selected)
    doc.capture = undefined
  }
}
