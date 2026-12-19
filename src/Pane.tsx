import { native, modifier, revealLabel } from './platform'
import type { Editor } from '@tiptap/core'
import { useLayoutEffect, useRef, useState, type MouseEvent, type CSSProperties } from 'react'
import {
  ArrowUpRight,
  FileQuestion,
  FileText,
  Minus,
  Plus,
  X,
  AlertCircle,
  Copy,
  RotateCcw,
} from 'lucide-react'
import { asDataURL, base, errorText, ext, isImage, isNote, join, parent, relativePath } from './files'
import { renderPreview, requiresPreview, richEditor } from './markdown'
import { sourceEditor } from './source'
import type { LocalDoc, Mode } from './document'
import { InsertMenu, ModeButtons, Toolbar } from './Toolbar'
import { Tool } from './ui'

type Props = {
  doc: LocalDoc
  open: (path: string) => void
  notify: (text: string) => void
  refresh: () => void
  copy: () => void
  discard: () => void
  outline: boolean
  closeOutline: () => void
  zoom: number
  zoomTo: (n: number) => void
}

function formatSize(size: number) {
  return size >= 1048576
    ? (size / 1048576).toFixed(1) + ' MB'
    : size >= 1024
      ? Math.ceil(size / 1024) + ' KB'
      : size + ' B'
}

function Outline({ area, close }: { area: HTMLDivElement | null; close: () => void }) {
  const [headings, set] = useState<Element[]>([])
  useLayoutEffect(() => {
    if (!area) return
    const update = () => set([...area.querySelectorAll('h1,h2,h3,h4,h5,h6')])
    update()
    const watch = new MutationObserver(update)
    watch.observe(area, { childList: true, subtree: true, characterData: true })
    return () => watch.disconnect()
  }, [area])
  return (
    <aside className="outline">
      <header>
        文档大纲
        <Tool label="收起大纲" icon={X} size={15} onClick={close} />
      </header>
      {!headings.length && <small>添加标题后会显示在这里</small>}
      {headings.map((node, i) => (
        <button
          key={i}
          style={{ paddingLeft: 8 + (Number(node.tagName[1]) - 1) * 12 }}
          onClick={() => node.scrollIntoView({ block: 'start', behavior: 'smooth' })}
        >
          {node.textContent || '空标题'}
        </button>
      ))}
    </aside>
  )
}

function count(text: string) {
  return (
    text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{Script=Latin}\p{N}]+/gu) || []
  ).length
}

export function Pane({
  doc,
  open,
  notify,
  refresh,
  copy,
  discard,
  outline,
  closeOutline,
  zoom,
  zoomTo,
}: Props) {
  const { path, data } = doc
  const note = data.kind === 'text' && isNote(path)
  const area = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [editor, setEditor] = useState<Editor>()
  const [mode, setMode] = useState<Mode>(doc.mode)
  const [limited, limit] = useState(doc.mode === 'preview')
  const ed = useRef<Editor | null>(null)
  const changeMode = (m: Mode) => {
    if (m !== 'source') {
      try {
        const protect = requiresPreview(doc.text)
        limit(protect)
        if (protect) m = 'preview'
      } catch {
        notify('这份文档无法渲染，请用源码编辑。')
        return
      }
    }
    doc.show(m)
    setMode(m)
  }

  async function upload(file: File) {
    try {
      if (!isImage(file.name) || file.size > 24 * 1024 * 1024)
        throw new Error('请选择 24 MB 以内的 PNG、JPEG、GIF、BMP、WebP 或 AVIF 图片。')
      const image = (await asDataURL(file)).split(',')[1]
      const dest = parent(path)
      const names = await doc.folder.list(dest, true)
      let name = file.name
      if (names.some((e) => base(e.path).toLowerCase() === name.toLowerCase())) {
        name = name.slice(0, name.lastIndexOf('.')) + '-' + Date.now() + '.' + ext(name)
      }
      if (!ed.current) return
      await doc.folder.create(join(dest, name), { image })
      const src = name.replace(/[()\s#?%<>\\]/g, (char) =>
        char === '(' ? '%28' : char === ')' ? '%29' : encodeURIComponent(char),
      )
      ed.current
        ?.chain()
        .focus()
        .setImage({ src, alt: name.replace(/[\[\]\\]/g, '') })
        .run()
      refresh()
    } catch (e) {
      notify(errorText(e))
    }
  }

  useLayoutEffect(() => {
    const el = area.current
    if (!el || data.kind !== 'text') return
    el.scrollTop = 0
    el.replaceChildren()
    if (mode === 'source') {
      const view = sourceEditor(el, doc)
      if (!doc.text) view.focus()
      return () => view.destroy()
    }
    try {
      if (mode === 'preview') {
        renderPreview(el, doc)
        return
      }
      const editor = richEditor(el, doc, upload)
      ed.current = editor
      setEditor(editor)
      if (!doc.text) editor.commands.focus('start')
      return () => {
        ed.current = null
        editor.destroy()
        setEditor(undefined)
      }
    } catch {
      notify('这份文档无法完整显示，已切换到源码编辑。')
      doc.show('source')
      setMode('source')
    }
  }, [doc, mode])

  const follow = (event: MouseEvent) => {
    const a = (event.target as Element).closest('a')
    if (!a) return
    event.preventDefault()
    if (mode === 'rich' && !event.metaKey && !event.ctrlKey) {
      notify('按住 ' + modifier + ' 再点链接可以打开。')
      return
    }
    const url = a.getAttribute('href') || ''
    if (/^https?:\/\//i.test(url)) {
      if (native) void native.postMessage({ action: 'link', url })
      else window.open(url, '_blank', 'noopener,noreferrer')
    } else {
      const dest = relativePath(path, url)
      if (dest) open(dest)
      else notify('无法打开该链接，请检查相对路径。')
    }
  }

  const label = note ? 'Markdown' : ext(path).toUpperCase() || '文本'
  const text = mode === 'rich' && editor ? editor.getText() : doc.text
  return (
    <>
      {doc.error && (
        <div className="problem">
          <AlertCircle size={16} />
          <span>{doc.error}</span>
          <button onClick={copy}>
            <Copy size={14} />
            另存副本
          </button>
          <button onClick={discard}>
            <RotateCcw size={14} />
            放弃更改
          </button>
        </div>
      )}
      {mode === 'rich' && editor && <Toolbar editor={editor} />}
      <input
        type="file"
        ref={input}
        hidden
        accept="image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          if (file) void upload(file)
          event.currentTarget.value = ''
        }}
      />
      <div className="work" style={{ '--scale': zoom / 100 } as CSSProperties}>
        {data.kind === 'text' && (
          <div
            className={'area ' + mode + (mode === 'preview' ? ' paper' : '')}
            ref={area}
            onClick={follow}
          />
        )}
        {data.kind === 'image' && (
          <div className="photo">
            <img alt={base(path)} src={data.content} style={{ zoom: zoom / 100 }} />
          </div>
        )}
        {data.kind === 'other' && (
          <div className="blank">
            <FileQuestion size={38} />
            <h2>{base(path)}</h2>
            <p>{formatSize(data.size)} · 暂不支持预览此文件</p>
            {doc.folder.reveal && (
              <button className="primary" onClick={() => doc.folder.reveal?.(path)}>
                <ArrowUpRight />
                {revealLabel}
              </button>
            )}
          </div>
        )}
        {outline && note && mode !== 'source' && <Outline area={area.current} close={closeOutline} />}
      </div>
      <footer className="status">
        <span>
          <FileText size={13} />
          {label}
        </span>
        {data.kind === 'text' ? (
          <>
            <span>
              {note
                ? count(text).toLocaleString() + ' 字'
                : doc.text.split('\n').length.toLocaleString() + ' 行'}
            </span>
            <span className="encoding">UTF-8</span>
          </>
        ) : (
          <span>{formatSize(data.size)}</span>
        )}
        {note && (
          <div className="writing-controls">
            {limited && mode === 'preview' && <small>含特殊格式，请在源码中编辑</small>}
            {mode === 'rich' && editor && <InsertMenu editor={editor} image={() => input.current?.click()} />}
            <ModeButtons mode={mode} change={changeMode} limited={limited} />
          </div>
        )}
        {data.kind !== 'other' && (
          <div className="zoom">
            <Tool
              label="缩小"
              size={14}
              icon={Minus}
              disabled={zoom <= 70}
              onClick={() => zoomTo(zoom - 10)}
            />
            <button onClick={() => zoomTo(100)} title="恢复默认大小">
              {zoom}%
            </button>
            <Tool
              label="放大"
              size={14}
              icon={Plus}
              disabled={zoom >= 180}
              onClick={() => zoomTo(zoom + 10)}
            />
          </div>
        )}
      </footer>
    </>
  )
}
