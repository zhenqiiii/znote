import { useEffect, useLayoutEffect, useReducer, useRef, useState, type PointerEvent } from 'react'
import {
  ArrowUpRight,
  Circle,
  Crop,
  Grid2X2,
  Pencil,
  Redo2,
  RotateCw,
  Square,
  Type,
  Undo2,
  Check,
} from 'lucide-react'
import { base, errorText } from './files'
import { Drawing, canvasBlob, type Mark, type Point, type ToolName } from './imageDrawing'
import { Modal, Tool } from './ui'

const tools = [
  ['rectangle', '方框', Square],
  ['ellipse', '圆框', Circle],
  ['arrow', '箭头', ArrowUpRight],
  ['pen', '画笔', Pencil],
  ['text', '文字', Type],
  ['mosaic', '马赛克', Grid2X2],
  ['crop', '裁剪', Crop],
] as const
const palette = ['#ef4141', '#ffb029', '#29af6e', '#2d84f5', '#22252a', '#ffffff']
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, Math.round(n)))

export function ImageEditor({
  image,
  path,
  format,
  close,
  save,
}: {
  image: HTMLImageElement
  path: string
  format: string
  close: () => void
  save: (blob: Blob) => Promise<void>
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const drawing = useRef<Drawing | undefined>(undefined)
  const gesture = useRef<{ pointer: number; mark: Mark }>(undefined)
  const frame = useRef(0)
  const [tool, choose] = useState<ToolName>('rectangle')
  const [color, setColor] = useState(palette[0])
  const [sizes, setSizes] = useState({ stroke: 3, text: 4, mosaic: 4 })
  const [text, setText] = useState('')
  const [anchor, setAnchor] = useState<Point>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [discard, confirmDiscard] = useState(false)
  const [, render] = useReducer((n) => n + 1, 0)
  const board = drawing.current
  const current = tool === 'mosaic' || tool === 'text' ? tool : 'stroke'
  const width = board?.canvas.width ?? image.naturalWidth,
    height = board?.canvas.height ?? image.naturalHeight
  const unit = Math.max(width, height) / 950
  const size = Math.max(
    1,
    Math.round(unit * sizes[current] * (current === 'text' ? 7 : current === 'mosaic' ? 3 : 1)),
  )
  const pending =
    tool === 'text' && anchor && text.trim()
      ? ({ tool, text, points: [anchor], color, size } as Mark)
      : undefined
  const changed = !!(board?.changed || pending)

  useLayoutEffect(() => {
    try {
      drawing.current = new Drawing(image, ref.current!)
      render()
    } catch (e) {
      setError(errorText(e))
    }
    return () => {
      cancelAnimationFrame(frame.current)
      drawing.current?.dispose()
      drawing.current = undefined
    }
  }, [image])

  useLayoutEffect(() => {
    if (tool === 'text') board?.preview(pending)
  }, [tool, text, anchor, color, size, board])

  function stop() {
    cancelAnimationFrame(frame.current)
    gesture.current = undefined
    board?.preview()
  }
  function finishText() {
    if (pending) board?.commit(pending)
    setAnchor(undefined)
    setText('')
    render()
  }
  function step(delta: -1 | 1) {
    if (!board || busy) return
    stop()
    if (pending && delta === -1) {
      setText('')
      setAnchor(undefined)
    } else board.step(delta)
    render()
  }
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (e.isComposing || busy || discard) return
      if (e.key === 'Escape' && (gesture.current || anchor)) {
        e.preventDefault()
        stop()
        setAnchor(undefined)
        setText('')
      }
      if (!(e.metaKey || e.ctrlKey) || e.target === field.current) return
      if (['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault()
        step(e.shiftKey || e.key.toLowerCase() === 'y' ? 1 : -1)
      }
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  })
  function point(e: PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    return {
      x: clamp(((e.clientX - rect.x) * width) / rect.width, width),
      y: clamp(((e.clientY - rect.y) * height) / rect.height, height),
    }
  }
  function start(e: PointerEvent<HTMLCanvasElement>) {
    if (!board || busy || discard || gesture.current || e.button !== 0 || !e.isPrimary) return
    e.preventDefault()
    const p = point(e)
    if (tool === 'text') {
      setAnchor(p)
      field.current?.focus()
      return
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    const mark = { tool, points: [p], size, color }
    gesture.current = { pointer: e.pointerId, mark }
    board.preview(mark)
  }
  function draw(e: PointerEvent<HTMLCanvasElement>, end = false) {
    const active = gesture.current
    if (!board || !active || active.pointer !== e.pointerId) return
    const { mark } = active
    const p = point(e)
    if (mark.tool === 'pen' || mark.tool === 'mosaic') mark.points.push(p)
    else mark.points[1] = p
    if (end) {
      cancelAnimationFrame(frame.current)
      gesture.current = undefined
      board.commit(mark)
      render()
    } else {
      cancelAnimationFrame(frame.current)
      frame.current = requestAnimationFrame(() => board.preview(mark))
    }
  }
  async function apply() {
    if (!board || busy || !changed || gesture.current) return
    setBusy(true)
    setError('')
    try {
      finishText()
      const blob = await canvasBlob(board.canvas, format)
      if (blob.size > 24 * 1024 * 1024) throw new Error('编辑后的图片超过 24 MB，请裁剪后再保存。')
      await save(blob)
      close()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  const requestClose = () => (changed ? confirmDiscard(true) : close())
  return (
    <Modal title="编辑图片" busy={busy} close={requestClose}>
      <fieldset className="image-tools" disabled={busy || discard}>
        <div className="draw-tools">
          {tools.map(([name, label, Icon]) => (
            <Tool
              key={name}
              icon={Icon}
              label={label}
              on={name === tool}
              onClick={() => {
                finishText()
                choose(name)
              }}
            >
              <span>{label}</span>
            </Tool>
          ))}
          <Tool
            icon={RotateCw}
            label="顺时针旋转"
            onClick={() => {
              finishText()
              board?.commit({ tool: 'rotate' })
            }}
          />
          <div className="draw-history">
            <Tool icon={Undo2} label="撤销" disabled={!changed} onClick={() => step(-1)} />
            <Tool
              icon={Redo2}
              label="重做"
              disabled={!board?.redoable || !!pending}
              onClick={() => step(1)}
            />
          </div>
        </div>
        <div className="draw-options">
          {tool === 'crop' ? (
            <small>拖动框选要保留的区域，松开完成裁剪。</small>
          ) : (
            <>
              {tool !== 'mosaic' && (
                <div className="draw-colors">
                  {palette.map((c, i) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={['红色', '黄色', '绿色', '蓝色', '黑色', '白色'][i]}
                      aria-pressed={color === c}
                      style={{ background: c }}
                      onClick={() => setColor(c)}
                    />
                  ))}
                </div>
              )}
              <label>
                {current === 'stroke' ? '粗细' : current === 'text' ? '字号' : '马赛克大小'}
                <input
                  type="range"
                  value={sizes[current]}
                  min="1"
                  max="10"
                  onChange={(e) => setSizes({ ...sizes, [current]: Number(e.target.value) })}
                />
              </label>
              {tool === 'text' && (
                <>
                  <textarea
                    ref={field}
                    rows={1}
                    maxLength={1000}
                    aria-label="图片文字"
                    placeholder="点击图片放置文字"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        if (pending) finishText()
                      }
                    }}
                  />
                  <Tool label="添加文字" icon={Check} disabled={!pending} onClick={finishText} />
                </>
              )}
              {tool === 'mosaic' && <small>在图片上涂抹</small>}
            </>
          )}
          <small className="draw-size">
            {width} × {height}
          </small>
        </div>
      </fieldset>
      <div className="image-stage">
        <canvas
          ref={ref}
          aria-label="图片画布"
          style={{
            width: 'min(100cqw, ' + (100 * width) / height + 'cqh)',
            cursor: tool === 'text' ? 'text' : 'crosshair',
          }}
          onPointerDown={start}
          onPointerMove={(e) => draw(e)}
          onPointerUp={(e) => draw(e, true)}
          onLostPointerCapture={() => {
            if (gesture.current) stop()
          }}
          onPointerCancel={stop}
          onContextMenu={(e) => e.preventDefault()}
        />
      </div>
      <footer>
        {discard ? (
          <>
            <span className="left">放弃未保存的图片修改？</span>
            <button onClick={() => confirmDiscard(false)}>继续编辑</button>
            <button className="danger" onClick={close}>
              放弃修改
            </button>
          </>
        ) : (
          <>
            {error ? (
              <span className="left warning" role="alert">
                {error}
              </span>
            ) : (
              <span className="left" title={path}>
                保存会覆盖「{base(path)}」，所有引用都会更新。
              </span>
            )}
            <button disabled={busy} onClick={close}>
              取消
            </button>
            <button
              className="primary"
              disabled={busy || !changed || (tool === 'text' && !!text.trim() && !anchor)}
              onClick={() => void apply()}
            >
              {busy ? '保存中…' : '保存到原图'}
            </button>
          </>
        )}
      </footer>
    </Modal>
  )
}
