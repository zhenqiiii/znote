export type Point = { x: number; y: number }
export type ToolName = 'pen' | 'arrow' | 'rectangle' | 'ellipse' | 'mosaic' | 'crop' | 'text'
export type Mark = {
  tool: ToolName
  points: Point[]
  size: number
  color: string
  text?: string
}
type Edit = Mark | { tool: 'rotate' }

export function canvasBlob(canvas: HTMLCanvasElement, type: string) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob?.size || blob.type !== type) reject(new Error('无法按原格式保存，原图未修改。'))
        else resolve(blob)
      },
      type,
      0.95,
    )
  })
}

export function editableFormat(path: string, content: string) {
  if (/\.jpe?g$/i.test(path) && content.split(',', 2)[1]?.startsWith('/9j/')) return 'image/jpeg'
  if (/\.png$/i.test(path)) {
    const data = atob(content.slice(content.indexOf(',') + 1))
    if (!data.startsWith('\x89PNG\r\n\x1a\n')) return
    // APNG declares its animation before the first image chunk.
    for (let i = 8; i + 12 <= data.length;) {
      const chunk = data.slice(i + 4, i + 8)
      if (chunk === 'acTL') return
      if (chunk === 'IDAT') return 'image/png'
      i +=
        12 +
        data.charCodeAt(i) * 16777216 +
        data.charCodeAt(i + 1) * 65536 +
        data.charCodeAt(i + 2) * 256 +
        data.charCodeAt(i + 3)
    }
  }
}

function bounds(mark: Mark) {
  const a = mark.points[0],
    b = mark.points.at(-1)!
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  }
}

function context(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('图片太大，无法编辑。')
  return ctx
}

function copy(canvas: HTMLCanvasElement, source: HTMLCanvasElement | HTMLImageElement) {
  const width = source instanceof HTMLImageElement ? source.naturalWidth : source.width
  const height = source instanceof HTMLImageElement ? source.naturalHeight : source.height
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const ctx = context(canvas)
  ctx.globalCompositeOperation = 'copy'
  ctx.drawImage(source, 0, 0)
  ctx.globalCompositeOperation = 'source-over'
}

function paint(ctx: CanvasRenderingContext2D, mark: Mark, pixels?: HTMLCanvasElement) {
  const { tool, points, color, size, text } = mark
  const a = points[0],
    b = points.at(-1)!
  const { x, y, width, height } = bounds(mark)
  const { canvas } = ctx
  ctx.save()
  ctx.strokeStyle = ctx.fillStyle = color
  ctx.lineWidth = size
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.beginPath()
  if (tool === 'text' && text) {
    ctx.font = '600 ' + size + 'px -apple-system, BlinkMacSystemFont, "Microsoft YaHei", sans-serif'
    ctx.textBaseline = 'top'
    const lines = text.split('\n')
    const left = Math.max(
      0,
      Math.min(a.x, canvas.width - Math.max(...lines.map((line) => ctx.measureText(line).width))),
    )
    const top = Math.max(0, Math.min(a.y, canvas.height - lines.length * size * 1.2))
    lines.forEach((line, i) => ctx.fillText(line, left, top + i * size * 1.2))
  } else if (tool === 'crop') {
    ctx.fillStyle = 'rgba(0,0,0,.52)'
    ctx.rect(0, 0, canvas.width, canvas.height)
    ctx.rect(x, y, width, height)
    ctx.fill('evenodd')
    ctx.strokeStyle = 'white'
    ctx.lineWidth = Math.max(1, canvas.width / 600)
    ctx.strokeRect(x, y, width, height)
  } else if (tool === 'rectangle') {
    ctx.strokeRect(x, y, width, height)
  } else if (tool === 'ellipse') {
    ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2)
    ctx.stroke()
  } else if (tool === 'arrow') {
    const angle = Math.atan2(b.y - a.y, b.x - a.x)
    const head = Math.min(size * 5, Math.hypot(b.y - a.y, b.x - a.x) * 0.55)
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    for (const theta of [angle - 0.55, angle + 0.55]) {
      ctx.moveTo(b.x, b.y)
      ctx.lineTo(b.x - head * Math.cos(theta), b.y - head * Math.sin(theta))
    }
    ctx.stroke()
  } else if (tool === 'pen' || tool === 'mosaic') {
    if (pixels) {
      ctx.lineWidth = size * 4
      ctx.imageSmoothingEnabled = false
      const pattern = ctx.createPattern(pixels, 'no-repeat')!
      pattern.setTransform(new DOMMatrix().scale(canvas.width / pixels.width, canvas.height / pixels.height))
      ctx.strokeStyle = pattern
    }
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(a.x + 0.01, a.y)
    for (const p of points) ctx.lineTo(p.x, p.y)
    ctx.stroke()
  }
  ctx.restore()
}

// History stores gestures in image pixels. Only the working copy and the
// preview are full-size canvases, even after many undo steps.
export class Drawing {
  private buffer = document.createElement('canvas')
  private pixels?: HTMLCanvasElement
  private edits: Edit[] = []
  private index = 0

  constructor(
    private image: HTMLImageElement,
    readonly canvas: HTMLCanvasElement,
  ) {
    copy(this.buffer, image)
    this.preview()
  }

  get changed() {
    return this.index > 0
  }
  get redoable() {
    return this.index < this.edits.length
  }

  preview(mark?: Mark) {
    copy(this.canvas, this.buffer)
    if (!mark) return
    if (mark.tool === 'mosaic' && !this.pixels) {
      const small = document.createElement('canvas')
      small.width = Math.max(1, Math.round(this.buffer.width / mark.size))
      small.height = Math.max(1, Math.round(this.buffer.height / mark.size))
      context(small).drawImage(this.buffer, 0, 0, small.width, small.height)
      this.pixels = small
    }
    paint(context(this.canvas), mark, mark.tool === 'mosaic' ? this.pixels : undefined)
  }

  private apply(edit: Edit) {
    const out = this.canvas,
      src = this.buffer
    if (edit.tool === 'rotate') {
      out.width = src.height
      out.height = src.width
      const ctx = context(out)
      ctx.save()
      ctx.translate(out.width, 0)
      ctx.rotate(Math.PI / 2)
      ctx.drawImage(src, 0, 0)
      ctx.restore()
    } else if (edit.tool === 'crop') {
      const { x, y, width, height } = bounds(edit)
      out.width = width
      out.height = height
      context(out).drawImage(src, x, y, width, height, 0, 0, width, height)
    } else this.preview(edit)
    copy(src, out)
    this.pixels = undefined
  }

  commit(edit: Edit) {
    if (
      edit.tool === 'crop' ||
      edit.tool === 'rectangle' ||
      edit.tool === 'ellipse' ||
      edit.tool === 'arrow'
    ) {
      const { width, height } = bounds(edit)
      if (edit.tool === 'arrow' ? width + height < 2 : width < 2 || height < 2) return this.preview()
    }
    this.apply(edit)
    this.edits.splice(this.index++, Infinity, edit)
  }

  step(delta: 1 | -1) {
    if (delta === 1 && this.redoable) this.apply(this.edits[this.index++])
    if (delta === -1 && this.changed) {
      this.index--
      this.pixels = undefined
      copy(this.buffer, this.image)
      for (let i = 0; i < this.index; i++) this.apply(this.edits[i])
      this.preview()
    }
  }

  dispose() {
    this.canvas.width = this.buffer.width = 0
    this.pixels = undefined
  }
}
