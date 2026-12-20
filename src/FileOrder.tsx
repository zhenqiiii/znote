import { ArrowDownWideNarrow, Check } from 'lucide-react'
import { base, type Entry } from './files'
import { native } from './platform'
import { Menu, Tool } from './ui'

const byName = [
  ['asc', '升序'],
  ['desc', '降序'],
] as const
const byDate = [
  ['desc', '新到旧'],
  ['asc', '旧到新'],
] as const
const fields = [
  { key: 'name', label: '文件名', options: byName },
  { key: 'modified', label: '修改时间', options: byDate },
  { key: 'created', label: '创建时间', options: byDate },
] as const

export type FileOrder = {
  field: (typeof fields)[number]['key']
  direction: 'asc' | 'desc'
}

export function readOrder(value?: string): FileOrder {
  const [key, direction] = (value ?? '').split('-')
  const field = fields.find((item) => item.key === key)?.key
  if (field && (field !== 'created' || native) && (direction === 'asc' || direction === 'desc')) {
    return { field, direction }
  }
  return { field: 'name', direction: 'asc' }
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

export function orderEntries(entries: Entry[], { field, direction }: FileOrder) {
  const sign = direction === 'asc' ? 1 : -1
  return [...entries].sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1
    if (field !== 'name') {
      const left = a[field]
      const right = b[field]
      // Undated items stay at the end of their group in either direction.
      if (left == null && right != null) return 1
      if (right == null && left != null) return -1
      if (left != null && right != null && left !== right) return sign * (left - right)
    }
    const name = collator.compare(base(a.path), base(b.path)) || a.path.localeCompare(b.path)
    return field === 'name' ? sign * name : name
  })
}

type Props = {
  order: FileOrder
  choose: (order: FileOrder) => void
  open: boolean
  toggle: () => void
  close: () => void
}

export function FileOrderMenu({ order, choose, open, toggle, close }: Props) {
  return (
    <div className="pop">
      <Tool label="文件排序" icon={ArrowDownWideNarrow} size={16} on={open} onClick={toggle} />
      {open && (
        <Menu at="trigger" close={close} className="file-order">
          {fields.map(({ key, label, options }) => (
            <div key={key}>
              {options.map(([direction, text]) => {
                const selected = order.field === key && order.direction === direction
                const unavailable = key === 'created' && !native
                return (
                  <button
                    key={direction}
                    aria-label={label + ' ' + text}
                    aria-pressed={selected}
                    disabled={unavailable}
                    title={unavailable ? '桌面版支持按创建时间排序' : undefined}
                    onClick={() => choose({ field: key, direction })}
                  >
                    <span>{label}</span>
                    <span>{text}</span>
                    {selected && <Check className="tail" />}
                  </button>
                )
              })}
            </div>
          ))}
        </Menu>
      )}
    </div>
  )
}
