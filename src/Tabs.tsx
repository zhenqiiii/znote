import { useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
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

function TabStrip({
  group,
  open,
  close,
  create,
  start,
  context,
  empty,
}: {
  group: Group
  open: (path: string) => void
  close: (doc: LocalDoc) => void
  create: () => void
  start: (tab: LocalDoc) => void
  context: (menu: { tab: LocalDoc; x: number; y: number }) => void
  empty: () => void
}) {
  const current = useRef<HTMLDivElement>(null)
  const { tabs, selected } = group
  useLayoutEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected, tabs])
  return (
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
              start(tab)
              e.dataTransfer.setData('application/x-znote-tab', tab.id)
              e.dataTransfer.effectAllowed = 'move'
            }}
          >
            <button role="tab" aria-selected={tab === selected} onClick={() => open(tab.path)}>
              {tab.dirty && <i />}
              <span>{base(tab.path)}</span>
            </button>
            <Tool icon={X} size={13} label={'关闭 ' + base(tab.path)} onClick={() => close(tab)} />
          </div>
        ))}
      </div>
      <Tool icon={Plus} label={'新建标签页 (' + shortcut('T') + ')'} onClick={create} />
      {!selected && <Tool icon={X} label="关闭空白分屏" onClick={empty} />}
    </div>
  )
}

function edge(e: DragEvent): Side | undefined {
  const box = e.currentTarget.querySelector('.work')?.getBoundingClientRect()
  if (!box || (e.target as Element).closest('.tabs')) return
  const x = (e.clientX - box.left) / box.width
  const y = (e.clientY - box.top) / box.height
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

export function Tabs({
  session,
  open,
  close,
  create,
  clear,
  children,
}: {
  session: Session
  open: (path: string) => void
  close: (doc: LocalDoc) => void
  create: () => void
  clear: () => void
  children: (doc: LocalDoc | undefined, current: boolean) => ReactNode
}) {
  const { layout } = session
  const { panels, dividers } = frames(layout.root)
  const drag = useRef<LocalDoc | undefined>(undefined)
  const [menu, setMenu] = useState<{ tab: LocalDoc; x: number; y: number }>()
  const [hint, setHint] = useState('')
  const [, resize] = useState(0)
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
  function finish() {
    drag.current = undefined
    setHint('')
  }
  function split(tab: LocalDoc, side: Side) {
    const group = layout.owner(tab)
    if (group) rearrange(() => layout.move(tab, group, side))
  }
  return (
    <div className="desk" onDragEnd={finish}>
      {panels.map(({ group, box }) => (
        <div
          key={group.id}
          className={'pane' + (group === layout.current ? ' focused' : '')}
          style={position(box)}
          data-drop={hint.startsWith(group.id) ? hint.slice(group.id.length) : undefined}
          onPointerDownCapture={() => focus(group)}
          onFocusCapture={() => focus(group)}
          onDragOverCapture={(e) => {
            if (!drag.current) return
            e.preventDefault()
            e.stopPropagation()
            e.dataTransfer.dropEffect = 'move'
            setHint((e.target as Element).closest('.tabs') ? '' : group.id + (edge(e) ?? 'center'))
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHint('')
          }}
          onDropCapture={(e) => {
            const item = drag.current
            if (!item) return
            e.preventDefault()
            e.stopPropagation()
            finish()
            const id = (e.target as Element).closest<HTMLElement>('[data-tab]')?.dataset.tab
            const index = group.tabs.findIndex((d) => d.id === id)
            const side = edge(e)
            if (
              item.id === id ||
              (!side && !id && group.tabs.includes(item) && !(e.target as Element).closest('.tabs'))
            )
              return
            rearrange(() => layout.move(item, group, side, index < 0 ? undefined : index))
          }}
        >
          <TabStrip
            group={group}
            open={open}
            close={close}
            create={create}
            context={setMenu}
            start={(d) => {
              drag.current = d
            }}
            empty={() => rearrange(() => layout.collapse(group))}
          />
          {children(group.selected, group === layout.current)}
        </div>
      ))}
      {dividers.map(({ node, box, parent }) => {
        const across = node.axis === 'x'
        function change(value: number, length: number) {
          const minimum = Math.min(0.45, (across ? 200 : 152) / length)
          node.ratio = Math.max(minimum, Math.min(1 - minimum, value))
          resize((v) => v + 1)
        }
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
            onPointerDown={(e) => {
              if (e.button === 0) {
                e.preventDefault()
                e.currentTarget.setPointerCapture(e.pointerId)
              }
            }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
              const rect = e.currentTarget.parentElement!.getBoundingClientRect()
              const length = (across ? rect.width * parent.width : rect.height * parent.height) / 100
              const offset = across
                ? e.clientX - rect.left - (rect.width * parent.x) / 100
                : e.clientY - rect.top - (rect.height * parent.y) / 100
              change(offset / length, length)
            }}
            onLostPointerCapture={session.remember}
            onDoubleClick={() => {
              change(0.5, Infinity)
              session.remember()
            }}
            onKeyDown={(e) => {
              if (!(across ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']).includes(e.key)) return
              e.preventDefault()
              const desk = e.currentTarget.parentElement!
              change(
                node.ratio + (['ArrowLeft', 'ArrowUp'].includes(e.key) ? -0.05 : 0.05),
                (across ? desk.clientWidth * parent.width : desk.clientHeight * parent.height) / 100,
              )
              session.remember()
            }}
          />
        )
      })}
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
