import brand from '../.build/brand.png'
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { X, type LucideIcon } from 'lucide-react'

export function Tool({
  label,
  icon: Icon,
  onClick,
  on,
  disabled,
  size = 17,
  className = '',
  children,
}: {
  label: string
  icon?: LucideIcon
  onClick?: () => void
  on?: boolean
  disabled?: boolean
  size?: number
  className?: string
  children?: ReactNode
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={disabled}
      className={'tool ' + className}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {Icon && <Icon size={size} />}
      {children}
    </button>
  )
}

export function Menu({
  close,
  children,
  className = '',
  at,
}: {
  close: () => void
  children: ReactNode
  className?: string
  at?: { x: number; y: number }
}) {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = panel.current!
    const place = () => {
      // Measure the CSS anchor before correcting for the window edges.
      el.style.translate = ''
      const rect = el.getBoundingClientRect()
      const x = Math.max(8, Math.min(at?.x ?? rect.left, window.innerWidth - rect.width - 8))
      const y = Math.max(8, Math.min(at?.y ?? rect.top, window.innerHeight - rect.height - 8))
      el.style.translate = `${x - rect.left}px ${y - rect.top}px`
    }
    // The selection toolbar also moves on resize. Measure after it has moved.
    let frame = 0
    const resize = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(place)
    }
    place()
    window.addEventListener('resize', resize)
    return () => {
      window.removeEventListener('resize', resize)
      cancelAnimationFrame(frame)
    }
  }, [at])
  useEffect(() => {
    const outside = (e: Event) => {
      const el = panel.current
      if (!el || el.contains(e.target as Node)) return
      if (!at && el.parentElement?.contains(e.target as Node)) return
      close()
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', esc)
    }
  }, [close, at])
  return (
    <div
      className={'menu ' + className + (at ? ' fixed' : '')}
      ref={panel}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        if ((e.target as Element).closest('button')) close()
      }}
    >
      {children}
    </div>
  )
}

export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    const input = dialog.querySelector('input')
    if (input) {
      input.focus()
      input.select()
    }
    return () => dialog.close()
  }, [])
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={close}
      onMouseDown={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <section>
        <header>
          <h3>{title}</h3>
          <Tool icon={X} label="关闭" onClick={close} />
        </header>
        {children}
      </section>
    </dialog>
  )
}

export function Brand() {
  return (
    <img alt="" aria-hidden width={38} height={38} src={brand} draggable={false} style={{ margin: '-3px' }} />
  )
}
