import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import { PanelLeft, PanelRight, PanelTop, PanelBottom, PanelsTopLeft, Plus, X } from 'lucide-react'
import type { LocalDoc } from './document'
import type { Session } from './session'
import type { Layout, Group, Divider, Side } from './layout'
import { base } from './files'
import { shortcut } from './platform'
import { Menu, Tool } from './ui'

type Box = { x: number; y: number; width: number; height: number }
function position(box: Box) {
  return { left: box.x + '%', top: box.y + '%', width: box.width + '%', height: box.height + '%' }
}

// Render groups as siblings with stable keys. Changing a divider or adding a
// neighbour must not remount editors and disturb composition or selection.
function frames(layout: Layout) {
  const panels: { group: Group; box: Box }[] = []
  const dividers: { node: Divider; box: Box; parent: Box }[] = []
  function visit(node: Layout, box: Box) {
    if ('tabs' in node) return void panels.push({ group: node, box })
    const { x, y, width, height } = box
    const w = width * node.ratio,
      h = height * node.ratio
    const across = node.axis === 'x'
    dividers.push({
      node,
      parent: box,
      box: across ? { ...box, x: x + w, width: 0 } : { ...box, y: y + h, height: 0 },
    })
    visit(node.first, across ? { ...box, width: w } : { ...box, height: h })
    visit(
      node.second,
      across ? { ...box, x: x + w, width: width - w } : { ...box, y: y + h, height: height - h },
    )
  }
  visit(layout, { x: 0, y: 0, width: 100, height: 100 })
  return { panels, dividers }
}

type Options = {
  session: Session
  open: (path: string) => void
  close: (doc: LocalDoc) => void
  create: () => void
  clear: () => void
  children: (doc: LocalDoc | undefined, current: boolean) => ReactNode
}

// Only the outer boxes change during a resize. Reuse the tab strips and editors.
const PaneContents = memo(function PaneContents({
  group,
  active,
  session,
  open,
  close,
  create,
  drag,
  context,
  clear,
  children,
}: Options & {
  group: Group
  active: boolean
  drag: RefObject<LocalDoc | undefined>
  context: (menu: { tab: LocalDoc; x: number; y: number }) => void
}) {
  const current = useRef<HTMLDivElement>(null)
  const { tabs, selected } = group
  useLayoutEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected, tabs])
  return (
    <>
      <div className="tabs">
        <div
          role="tablist"
          aria-label="已打开的文件"
          onWheel={(e) => {
            if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY
          }}
        >
          {tabs.map((tab) => (
            <div
              key={tab.id}
              ref={tab === selected ? current : undefined}
              data-tab={tab.id}
              className={'tab' + (tab === selected ? ' selected' : '')}
              title={tab.path}
              draggable
              onContextMenu={(event) => {
                event.preventDefault()
                context({ tab, x: event.clientX, y: event.clientY })
              }}
              onDragStart={(e) => {
                drag.current = tab
                e.dataTransfer.setData('application/x-znote-tab', tab.id)
                e.dataTransfer.effectAllowed = 'move'
              }}
            >
              <button role="tab" aria-selected={tab === selected} onClick={() => open(tab.path)}>
                {tab.unsaved && <i />}
                <span>{base(tab.path)}</span>
              </button>
              <Tool icon={X} size={13} label={'关闭 ' + base(tab.path)} onClick={() => close(tab)} />
            </div>
          ))}
        </div>
        <Tool icon={Plus} label={'新建标签页 (' + shortcut('T') + ')'} onClick={create} />
        {!selected && (
          <Tool
            icon={X}
            label="关闭空白分屏"
            onClick={() => {
              clear()
              session.rearrange(() => session.layout.collapse(group))
            }}
          />
        )}
      </div>
      {children(selected, active)}
    </>
  )
})

function edge(panel: Element, clientX: number, clientY: number): Side | undefined {
  const box = panel.querySelector('.work')?.getBoundingClientRect()
  if (!box || !box.width || !box.height) return
  const x = (clientX - box.left) / box.width
  const y = (clientY - box.top) / box.height
  const nearest = Math.min(x, y, 1 - x, 1 - y)
  if (nearest > 0.26) return
  if (x === nearest) return 'left'
  if (y === nearest) return 'top'
  return nearest === 1 - x ? 'right' : 'bottom'
}

const directions = [
  ['left', '向左分屏', PanelLeft],
  ['right', '向右分屏', PanelRight],
  ['top', '向上分屏', PanelTop],
  ['bottom', '向下分屏', PanelBottom],
] as const

function placePreview(el: HTMLElement, box: Box, side: Side | 'center') {
  const { x, y, width, height } = box
  const w = side === 'left' || side === 'right' ? width / 2 : width
  const h = side === 'top' || side === 'bottom' ? height / 2 : height
  const left = side === 'right' ? x + w : x
  const top = side === 'bottom' ? y + h : y
  el.style.setProperty('--sx', String(w / 100))
  el.style.setProperty('--sy', String(h / 100))
  el.style.transform = `translate(${left}%, ${top}%) scale(var(--sx), var(--sy))`
}

export function Tabs(props: Options) {
  const { session, close, clear } = props
  const { layout } = session
  const { panels, dividers } = frames(layout.root)
  const initialGroups = useMemo(() => new Set(layout.groups.map((g) => g.id)), [layout])
  const drag = useRef<LocalDoc | undefined>(undefined)
  const [menu, setMenu] = useState<{ tab: LocalDoc; x: number; y: number }>()
  const preview = useRef<HTMLDivElement>(null)
  const previewFrame = useRef(0)
  const [, resize] = useState(0)
  const resizeFrame = useRef(0)
  const sizing = useRef<{
    pointer: number
    node: Divider
    start: number
    initial: number
    length: number
    next: number
  }>(undefined)
  useLayoutEffect(
    () => () => {
      cancelAnimationFrame(previewFrame.current)
      cancelAnimationFrame(resizeFrame.current)
      resizeFrame.current = 0
      sizing.current = undefined
      drag.current = undefined
    },
    [session],
  )
  function change(node: Divider, value: number, length: number) {
    const minimum = Math.min(0.45, (node.axis === 'x' ? 200 : 152) / length)
    const ratio = Math.max(minimum, Math.min(1 - minimum, value))
    if (node.ratio === ratio) return
    node.ratio = ratio
    resize((v) => v + 1)
  }
  function startResize(e: PointerEvent<HTMLDivElement>, node: Divider, parent: Box) {
    if (e.button !== 0 || sizing.current) return
    const rect = e.currentTarget.parentElement!.getBoundingClientRect()
    const across = node.axis === 'x'
    const length = (across ? rect.width * parent.width : rect.height * parent.height) / 100
    if (!length) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    sizing.current = {
      pointer: e.pointerId,
      node,
      start: across ? e.clientX : e.clientY,
      initial: node.ratio,
      length,
      next: node.ratio,
    }
  }
  function moveResize(e: PointerEvent<HTMLDivElement>) {
    const s = sizing.current
    if (!s || e.pointerId !== s.pointer) return
    const point = s.node.axis === 'x' ? e.clientX : e.clientY
    s.next = s.initial + (point - s.start) / s.length
    if (!resizeFrame.current)
      resizeFrame.current = requestAnimationFrame(() => {
        resizeFrame.current = 0
        flushSync(() => change(s.node, s.next, s.length))
      })
  }
  function endResize(e: PointerEvent<HTMLDivElement>) {
    const s = sizing.current
    if (!s || e.pointerId !== s.pointer) return
    if (e.type === 'pointerup') moveResize(e)
    cancelAnimationFrame(resizeFrame.current)
    resizeFrame.current = 0
    sizing.current = undefined
    change(s.node, s.next, s.length)
    session.remember()
  }
  function rearrange(update: () => void) {
    clear()
    session.rearrange(update)
  }
  function focus(group: Group) {
    if (group === layout.current || !layout.groups.includes(group)) return
    rearrange(() => {
      layout.current = group
    })
  }
  function hint(group?: Group, box?: Box, side: Side | 'center' = 'center') {
    cancelAnimationFrame(previewFrame.current)
    const el = preview.current
    if (!el) return
    if (!group || !box) {
      delete el.dataset.drop
      delete el.dataset.group
      return
    }
    if (el.dataset.group === group.id && el.dataset.drop === side) return
    el.toggleAttribute('data-slide', !!el.dataset.drop)
    el.dataset.group = group.id
    el.dataset.drop = side
    placePreview(el, box, side)
  }
  function dragOver(e: DragEvent, group: Group, box: Box) {
    if (!drag.current) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    if ((e.target as Element).closest('.tabs')) return hint()
    const { currentTarget, clientX, clientY } = e
    cancelAnimationFrame(previewFrame.current)
    previewFrame.current = requestAnimationFrame(() =>
      hint(group, box, edge(currentTarget, clientX, clientY)),
    )
  }
  function finish() {
    drag.current = undefined
    hint()
  }
  function split(tab: LocalDoc, side: Side) {
    const group = layout.owner(tab)
    if (group) rearrange(() => layout.move(tab, group, side))
  }
  return (
    <div
      className="desk"
      onDragEnd={finish}
      onDragLeave={(e) => {
        if (!drag.current || e.currentTarget.contains(e.relatedTarget as Node | null)) return
        cancelAnimationFrame(previewFrame.current)
        previewFrame.current = requestAnimationFrame(() => hint())
      }}
    >
      {panels.map(({ group, box }) => (
        <div
          key={group.id}
          className={'pane' + (group === layout.current ? ' focused' : '')}
          data-enter={initialGroups.has(group.id) ? undefined : ''}
          style={position(box)}
          onPointerDownCapture={() => focus(group)}
          onFocusCapture={() => focus(group)}
          onDragEnterCapture={(e) => dragOver(e, group, box)}
          onDragOverCapture={(e) => dragOver(e, group, box)}
          onDropCapture={(e) => {
            const item = drag.current
            if (!item) return
            e.preventDefault()
            e.stopPropagation()
            finish()
            const id = (e.target as Element).closest<HTMLElement>('[data-tab]')?.dataset.tab
            const index = group.tabs.findIndex((d) => d.id === id)
            const side = (e.target as Element).closest('.tabs')
              ? undefined
              : edge(e.currentTarget, e.clientX, e.clientY)
            if (
              item.id === id ||
              (!side && !id && group.tabs.includes(item) && !(e.target as Element).closest('.tabs'))
            )
              return
            rearrange(() => layout.move(item, group, side, index < 0 ? undefined : index))
          }}
        >
          <PaneContents
            {...props}
            group={group}
            active={group === layout.current}
            context={setMenu}
            drag={drag}
          />
        </div>
      ))}
      {dividers.map(({ node, box, parent }) => {
        const across = node.axis === 'x'
        return (
          <div
            key={node.id}
            className={'divider ' + node.axis}
            role="separator"
            tabIndex={0}
            aria-label="调整分屏大小"
            aria-orientation={across ? 'vertical' : 'horizontal'}
            aria-valuenow={Math.round(node.ratio * 100)}
            style={position(box)}
            title="拖动调整大小，双击平分"
            onPointerDown={(e) => startResize(e, node, parent)}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onLostPointerCapture={endResize}
            onDoubleClick={() => {
              change(node, 0.5, Infinity)
              session.remember()
            }}
            onKeyDown={(e) => {
              if (!(across ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']).includes(e.key)) return
              e.preventDefault()
              const desk = e.currentTarget.parentElement!
              change(
                node,
                node.ratio + (['ArrowLeft', 'ArrowUp'].includes(e.key) ? -0.05 : 0.05),
                (across ? desk.clientWidth * parent.width : desk.clientHeight * parent.height) / 100,
              )
              session.remember()
            }}
          />
        )
      })}
      <div ref={preview} className="split-preview" aria-hidden="true" />
      {menu &&
        createPortal(
          <Menu at={menu} close={() => setMenu(undefined)}>
            {directions.map(([side, label, Icon]) => (
              <button key={side} onClick={() => split(menu.tab, side)}>
                <Icon />
                {label}
              </button>
            ))}
            {panels.length > 1 && (
              <button onClick={() => rearrange(() => layout.merge())}>
                <PanelsTopLeft />
                合并全部分屏
              </button>
            )}
            <hr />
            <button onClick={() => close(menu.tab)}>
              <X />
              关闭标签页
            </button>
          </Menu>,
          document.body,
        )}
    </div>
  )
}
