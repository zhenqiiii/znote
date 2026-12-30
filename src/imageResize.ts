import type { NodeViewRendererProps } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { NodeSelection } from '@tiptap/pm/state'
import type { NodeView } from '@tiptap/pm/view'
import { moveImage } from './imageDrag'

const minWidth = 48

export function resizableImage(
  image: HTMLImageElement,
  { view, getPos, node }: NodeViewRendererProps,
): NodeView {
  const dom = document.createElement('div')
  dom.className = 'note-image'
  image.draggable = false
  dom.append(image)

  let width = Number(node.attrs.width) || null
  let cancel: (() => void) | undefined

  function display(value: number | null) {
    if (value) image.width = value
    else image.removeAttribute('width')
  }

  function limit() {
    const parent = dom.parentElement!
    const css = getComputedStyle(parent)
    return Math.round(parent.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight))
  }

  // Only commit once per gesture. Keep the original file, path, alt text and title.
  function commit(value: number | null, focus = true) {
    if (value === width || view.isDestroyed) return
    const pos = getPos()
    if (pos === undefined) return
    const tr = closeHistory(view.state.tr).setNodeAttribute(pos, 'width', value)
    tr.setSelection(NodeSelection.create(tr.doc, pos))
    view.dispatch(tr)
    if (focus) view.focus()
  }

  function resizeImage(event: PointerEvent, handle: HTMLElement) {
    const rect = image.getBoundingClientRect()
    const scale = Number(document.documentElement.style.zoom) || 1
    const initial = Math.round(rect.width / scale)
    const maximum = Math.max(initial, limit())
    const minimum = Math.min(minWidth, initial)
    const slope = handle.dataset.resizeHandle === 'right' ? 0 : rect.height / rect.width
    let next = initial

    function resize(e: PointerEvent) {
      const dx = e.clientX - event.clientX
      const dy = e.clientY - event.clientY
      // Project corner movement onto the diagonal. A side drag uses only the horizontal distance.
      const delta = (dx + slope * dy) / (1 + slope * slope) / scale
      const value = Math.max(minimum, Math.min(maximum, Math.round(initial + delta)))
      if (value === next) return
      next = value
      display(next)
      dom.dataset.size = next + ' × ' + Math.round((next * image.naturalHeight) / image.naturalWidth)
    }

    const finish = (e?: PointerEvent) => {
      if (e) resize(e)
      delete dom.dataset.size
      display(width)
      if (e && next !== initial) commit(next)
    }
    return { move: resize, finish }
  }

  function start(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary || !image.naturalWidth || cancel) return
    const pos = getPos()
    if (pos === undefined || !view.editable || view.composing) return
    const source = NodeSelection.create(view.state.doc, pos)
    const handle = event.currentTarget as HTMLElement
    const gesture = handle === image ? moveImage(event, image, view, source) : resizeImage(event, handle)
    if (!gesture) return
    event.preventDefault()
    if (!view.state.selection.eq(source))
      view.dispatch(view.state.tr.setSelection(source).setMeta('pointer', true))
    view.focus()
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }

    const finish = (e?: PointerEvent) => {
      controller.abort()
      cancel = undefined
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId)
      gesture.finish(e)
    }

    cancel = () => finish()
    if (event.buttons & 1) handle.setPointerCapture(event.pointerId)
    window.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerId !== event.pointerId) return
        // Some macOS input sources report no buttons even on the initial press.
        if (event.buttons & 1 && !(e.buttons & 1)) return finish()
        gesture.move(e)
      },
      options,
    )
    window.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId !== event.pointerId) return
        finish(e.button === 0 ? e : undefined)
      },
      options,
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        finish()
      },
      options,
    )
    window.addEventListener('blur', cancel, options)
    window.addEventListener(
      'pointercancel',
      (e) => {
        if (e.pointerId === event.pointerId) finish()
      },
      options,
    )
    handle.addEventListener('lostpointercapture', cancel, options)
  }

  function handle(direction: string) {
    const grip = document.createElement('span')
    grip.dataset.resizeHandle = direction
    grip.title = '拖动调整图片大小，双击恢复默认大小'
    grip.addEventListener('pointerdown', start)
    grip.addEventListener('dblclick', (e) => {
      e.preventDefault()
      commit(null)
    })
    dom.append(grip)
    return grip
  }

  image.addEventListener('pointerdown', start)
  display(width)
  const slider = handle('right')
  handle('bottom-right')
  slider.setAttribute('role', 'slider')
  slider.setAttribute('aria-label', '图片宽度')
  slider.tabIndex = 0
  const describe = () => {
    slider.setAttribute('aria-valuemin', String(Math.min(image.offsetWidth, minWidth)))
    slider.setAttribute('aria-valuemax', String(limit()))
    slider.setAttribute('aria-valuenow', String(image.offsetWidth))
  }
  slider.addEventListener('focus', describe)
  slider.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || cancel) return
    e.preventDefault()
    const delta = e.key === 'ArrowLeft' ? -10 : 10
    const maximum = limit()
    const next = e.key === 'Home' ? minWidth : e.key === 'End' ? maximum : image.offsetWidth + delta
    const value = Math.min(maximum, Math.max(minWidth, next))
    if (value !== image.offsetWidth) commit(value, false)
    describe()
  })

  return {
    dom,
    stopEvent: (e) => e.target instanceof HTMLElement && e.target.hasAttribute('data-resize-handle'),
    update(next) {
      if (
        next.type !== node.type ||
        ['src', 'alt', 'title'].some((key) => next.attrs[key] !== node.attrs[key])
      )
        return false
      cancel?.()
      width = Number(next.attrs.width) || null
      display(width)
      return true
    },
    destroy: () => cancel?.(),
  }
}
