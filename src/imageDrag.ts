import { closeHistory } from '@tiptap/pm/history'
import { NodeSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

// Block images belong between paragraphs. Pick a gap by vertical position
// alone, so crossing a word or the side of an image can't change the drop.
function gapAt(paper: HTMLElement, y: number) {
  const blocks = paper.children
  let low = 0
  let high = blocks.length
  while (low < high) {
    const mid = (low + high) >>> 1
    const rect = blocks[mid].getBoundingClientRect()
    if (y < rect.top + rect.height / 2) high = mid
    else low = mid + 1
  }
  const before = blocks[low - 1]?.getBoundingClientRect()
  const after = blocks[low]?.getBoundingClientRect()
  if (!before) return { index: low, top: after.top - 8 }
  if (!after) return { index: low, top: before.bottom + 8 }
  return { index: low, top: (before.bottom + after.top) / 2 }
}

function guides(paper: HTMLElement, image: HTMLImageElement, scale: number) {
  const rect = paper.getBoundingClientRect()
  const inset = parseFloat(getComputedStyle(paper).paddingLeft)
  const preview = image.cloneNode() as HTMLImageElement
  preview.className = 'image-drag-preview'
  preview.setAttribute('aria-hidden', 'true')
  const line = document.createElement('div')
  line.className = 'image-drop-line'
  line.style.left = rect.left / scale + inset + 'px'
  line.style.width = rect.width / scale - inset * 2 + 'px'
  image.dataset.moving = ''
  document.body.append(preview, line)
  return { preview, line }
}

export function moveImage(
  event: PointerEvent,
  image: HTMLImageElement,
  view: EditorView,
  source: NodeSelection,
) {
  const paper = view.dom
  const area = paper.parentElement
  const { doc, selection } = view.state
  // Leave modified drags, multi-block selections and nested content to the editor.
  if (!area || event.pointerType === 'touch' || source.$from.depth) return
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (!(selection instanceof NodeSelection) && selection.from <= source.from && selection.to >= source.to)
    return

  const scale = Number(document.documentElement.style.zoom) || 1
  let point = event
  let frame = 0
  let last = 0
  let markers: ReturnType<typeof guides> | undefined

  const target = ({ clientX: x, clientY: y }: PointerEvent) => {
    const bounds = area.getBoundingClientRect()
    if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) return
    return { bounds, ...gapAt(paper, y) }
  }

  const paint = (time: number) => {
    frame = 0
    if (!markers) return
    const { preview, line } = markers
    const { clientX: x, clientY: y } = point
    const gap = target(point)
    preview.style.transform = `translate3d(${x / scale + 14}px, ${y / scale + 12}px, 0)`
    line.hidden = !gap || gap.top < gap.bounds.top || gap.top > gap.bounds.bottom
    if (!gap) return
    const { bounds, top } = gap
    line.style.transform = `translateY(${Math.round(top / scale) - 1}px)`

    // Keep scrolling while the pointer rests at the edge, independent of refresh rate.
    const zone = Math.min(56 * scale, bounds.height / 4)
    const speed = Math.max(0, 1 - (bounds.bottom - y) / zone) - Math.max(0, 1 - (y - bounds.top) / zone)
    const elapsed = Math.min(32, time - last)
    last = time
    if (!speed) return
    const start = area.scrollTop
    area.scrollTop += Math.sign(speed) * Math.ceil(Math.abs(speed) * elapsed * 0.8)
    if (area.scrollTop !== start) frame = requestAnimationFrame(paint)
  }

  function move(e: PointerEvent) {
    if (!markers) {
      if (Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 5) return
      markers = guides(paper, image, scale)
    }
    point = e
    if (!frame) frame = requestAnimationFrame(paint)
  }

  function finish(e?: PointerEvent) {
    if (!markers) return
    cancelAnimationFrame(frame)
    markers.preview.remove()
    markers.line.remove()
    delete image.dataset.moving
    if (!e || view.isDestroyed || view.state.doc !== doc) return
    const gap = target(e)
    if (!gap) return
    const dest = view.posAtDOM(paper, gap.index)
    if (dest === source.from || dest === source.to) return
    const tr = closeHistory(view.state.tr).delete(source.from, source.to)
    const pos = tr.mapping.map(dest)
    tr.insert(pos, source.node)
    tr.setSelection(NodeSelection.create(tr.doc, pos))
    view.dispatch(tr.setMeta('uiEvent', 'drop'))
  }
  return { move, finish }
}
