import type { Editor } from '@tiptap/core'
import { Selection } from '@tiptap/pm/state'
import { EditorView } from '@codemirror/view'
import { marked } from 'marked'
import { splitNote } from './markdown'
import type { LocalDoc, Mode } from './document'

export type View = { area: HTMLElement; rich?: Editor; source?: EditorView; mode: Mode }

// Top-level Markdown blocks correspond to the top-level nodes in both rendered views.
// Keep the exact pixel offset as well, especially for long tables and code blocks.
function offsets(text: string) {
  const { body, header } = splitNote(text)
  let offset = header.length
  const result: number[] = []
  for (const token of marked.lexer(body)) {
    if (token.type !== 'space' && token.type !== 'def') result.push(offset)
    offset += token.raw.length
  }
  return result
}

export function trackPosition(doc: LocalDoc, view: View, remember: () => void) {
  const { area, rich, source, mode } = view
  const box = source?.scrollDOM ?? area
  const paper = rich?.view.dom ?? area
  const previous = doc.position
  let timer: number | undefined
  let frame = 0
  let restoring = true
  const capture = () => {
    if (!area.isConnected || !area.clientHeight) return
    let block = 0
    if (source) {
      const top = source.lineBlockAtHeight(Math.max(0, box.scrollTop)).from
      block = top
    } else {
      const top = area.getBoundingClientRect().top + 8
      const children = paper.children
      let high = children.length
      while (block < high) {
        const mid = (block + high) >>> 1
        if (children[mid].getBoundingClientRect().bottom < top) block = mid + 1
        else high = mid
      }
    }
    const cursor =
      source?.state.selection.main.head ?? rich?.state.selection.head ?? doc.position?.cursor ?? 0
    doc.position = { mode, scroll: box.scrollTop, cursor, block }
  }
  doc.capture = capture
  const changed = () => {
    if (restoring) return
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      capture()
      remember()
    }, 350)
  }
  const stopRestore = () => {
    restoring = false
  }
  const restore = () => {
    if (!previous || !restoring || doc.capture !== capture) return
    const same = mode === previous.mode
    let block = previous.block
    if (!same && previous.mode === 'source') {
      block = Math.max(
        0,
        offsets(doc.text).findLastIndex((offset) => offset <= previous.block),
      )
    }
    if (source) {
      const point = same ? previous.cursor : (offsets(doc.text)[block] ?? 0)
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
      if (!restoring) return
      if (same) box.scrollTop = previous.scroll
      else if (!source) {
        const target = paper.children[block]
        if (block && target)
          box.scrollTop += target.getBoundingClientRect().top - area.getBoundingClientRect().top - 8
        else box.scrollTop = 0
      }
    }
    scroll()
    if (source) frame = requestAnimationFrame(scroll)
    const images = Array.from(paper.querySelectorAll('img'))
    for (const img of images) img.addEventListener('load', scroll, { once: true })
  }
  if (previous) restore()
  if (doc.focus || !doc.text) {
    rich?.view.focus()
    source?.focus()
    doc.focus = false
  }
  const events = ['pointerdown', 'wheel', 'keydown', 'touchstart']
  for (const event of events) window.addEventListener(event, stopRestore, true)
  box.addEventListener('scroll', changed)
  document.addEventListener('selectionchange', changed)
  const end = window.setTimeout(() => {
    stopRestore()
    changed()
  }, 900)
  return () => {
    capture()
    clearTimeout(timer)
    clearTimeout(end)
    cancelAnimationFrame(frame)
    restoring = false
    for (const event of events) window.removeEventListener(event, stopRestore, true)
    box.removeEventListener('scroll', changed)
    document.removeEventListener('selectionchange', changed)
    doc.capture = undefined
  }
}
