import { native, modifier, revealLabel } from './platform'
import type { Editor } from '@tiptap/core'
import { useLayoutEffect, useRef, useState, type MouseEvent, type CSSProperties, type RefObject } from 'react'
import { ArrowUpRight, FileQuestion, FileText, X, AlertCircle, Copy, RotateCcw } from 'lucide-react'
import { base, errorText, ext, isNote, relativePath } from './files'
import { storeImage, type AttachmentLocation } from './attachments'
import { renderPreview, requiresPreview, richEditor } from './markdown'
import { sourceEditor } from './source'
import type { LocalDoc, Mode } from './document'
import { InsertMenu, ModeButtons, Toolbar } from './Toolbar'
import { Tool } from './ui'
import { ZoomControls, type Zoom } from './Zoom'

type Props = {
  active: boolean
  resumeEditing: boolean
  doc: LocalDoc
  open: (path: string) => void
  notify: (text: string) => void
  refresh: () => void
  copy: () => void
  discard: () => void
  outline: boolean
  closeOutline: () => void
  zoom: Zoom
  attachments: AttachmentLocation
}

function formatSize(size: number) {
  return size >= 1048576
    ? (size / 1048576).toFixed(1) + ' MB'
    : size >= 1024
      ? Math.ceil(size / 1024) + ' KB'
      : size + ' B'
}

function Outline({
  area,
  open,
  close,
}: {
  area: RefObject<HTMLDivElement | null>
  open: boolean
  close: () => void
}) {
  const [headings, set] = useState<Element[]>([])
  useLayoutEffect(() => {
    const content = area.current
    if (!open || !content) return
    const update = () => set([...content.querySelectorAll('h1,h2,h3,h4,h5,h6')])
    update()
    const watch = new MutationObserver(update)
    watch.observe(content, { childList: true, subtree: true, characterData: true })
    return () => watch.disconnect()
  }, [area, open])
  return (
    <aside className="outline" inert={!open}>
      <header>
        文档大纲
        <Tool label="收起大纲" icon={X} size={15} onClick={close} />
      </header>
      {!headings.length && <small>添加标题后会显示在这里</small>}
      {headings.map((node, i) => (
        <button
          key={i}
          style={{ paddingLeft: 8 + (Number(node.tagName[1]) - 1) * 12 }}
          onClick={() =>
            node.scrollIntoView({
              block: 'start',
              behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
            })
          }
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
  active,
  resumeEditing,
  doc,
  open,
  notify,
  refresh,
  copy,
  discard,
  outline,
  closeOutline,
  zoom,
  attachments,
}: Props) {
  const { path, data } = doc
  const note = data.kind === 'text' && isNote(path)
  const area = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [editor, setEditor] = useState<Editor>()
  const [mode, setMode] = useState<Mode>(doc.mode)
  const [limited, limit] = useState(doc.mode === 'preview')
  const ed = useRef<Editor | null>(null)
  const source = useRef<ReturnType<typeof sourceEditor> | null>(null)
  const wasActive = useRef(active)
  useLayoutEffect(() => {
    // The editor knows the saved selection. Focusing its DOM node resets the caret.
    if (active && !wasActive.current && resumeEditing) {
      ed.current?.view.focus()
      source.current?.focus()
    }
    wasActive.current = active
  }, [active, resumeEditing])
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

  // The editor keeps its paste and drop handlers when attachment settings change.
  const location = useRef(attachments)
  useLayoutEffect(() => {
    location.current = attachments
  }, [attachments])

  function upload(file: File) {
    const target = ed.current
    const destination = location.current
    if (!target) return
    // Reserve names in insertion order, including rapid clipboard pastes.
    doc.uploads = doc.uploads
      .then(async () => {
        if (target.isDestroyed) return
        const image = await storeImage(doc.folder, path, destination, file)
        if (target.isDestroyed) return
        // An image inserted into an empty note remains selected.
        const chain = target.chain().focus()
        if (target.isActive('image')) {
          chain.insertContentAt(target.state.selection.to, { type: 'image', attrs: image })
        } else {
          chain.setImage(image)
        }
        chain.run()
        refresh()
      })
      .catch((e) => notify(errorText(e)))
  }

  useLayoutEffect(() => {
    const el = area.current
    if (!el || data.kind !== 'text') return
    el.scrollTop = 0
    el.replaceChildren()
    if (mode === 'source') {
      const view = sourceEditor(el, doc)
      source.current = view
      if (!doc.text) view.focus()
      return () => {
        source.current = null
        view.destroy()
      }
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
      {active && mode === 'rich' && editor && <Toolbar editor={editor} />}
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
      <div className="work" style={{ '--scale': zoom.level / 100 } as CSSProperties}>
        {data.kind === 'text' && (
          <div
            className={'area ' + mode + (mode === 'preview' ? ' paper' : '')}
            ref={area}
            onClick={follow}
          />
        )}
        {data.kind === 'image' && (
          <div className="photo">
            <img alt={base(path)} src={data.content} />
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
        {note && mode !== 'source' && <Outline area={area} open={outline} close={closeOutline} />}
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
        {data.kind !== 'other' && <ZoomControls {...zoom} />}
      </footer>
    </>
  )
}
