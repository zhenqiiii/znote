import { useLayoutEffect, useRef } from 'react'
import { Plus, X } from 'lucide-react'
import type { LocalDoc } from './document'
import { base } from './files'
import { shortcut } from './platform'
import { Tool } from './ui'

export function Tabs({
  tabs,
  active,
  open,
  close,
  reorder,
  create,
}: {
  tabs: LocalDoc[]
  active?: LocalDoc
  open: (path: string) => void
  close: (doc: LocalDoc) => void
  reorder: (tabs: LocalDoc[]) => void
  create: () => void
}) {
  const current = useRef<HTMLDivElement>(null)
  const drag = useRef<LocalDoc | null>(null)
  useLayoutEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, tabs])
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
            ref={tab === active ? current : undefined}
            className={'tab' + (tab === active ? ' selected' : '')}
            title={tab.path}
            draggable
            onDragStart={(e) => {
              drag.current = tab
              e.dataTransfer.setData('application/x-znote-tab', tab.id)
              e.dataTransfer.effectAllowed = 'move'
            }}
            onDragOver={(e) => {
              if (drag.current) e.preventDefault()
            }}
            onDragEnd={() => (drag.current = null)}
            onDrop={(e) => {
              const item = drag.current
              if (!item || item === tab) return
              e.preventDefault()
              const next = tabs.filter((d) => d !== item)
              next.splice(tabs.indexOf(tab), 0, item)
              reorder(next)
              drag.current = null
            }}
          >
            <button role="tab" aria-selected={tab === active} onClick={() => open(tab.path)}>
              {tab.dirty && <i />}
              <span>{base(tab.path)}</span>
            </button>
            <Tool icon={X} size={13} label={'关闭 ' + base(tab.path)} onClick={() => close(tab)} />
          </div>
        ))}
      </div>
      <Tool icon={Plus} label={'新建标签页 (' + shortcut('T') + ')'} onClick={create} />
    </div>
  )
}
