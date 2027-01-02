import { FindBar } from './FindBar'
import type { FindRequest } from './search'
import { restoreRichFocus, trackPosition, type View } from './reading'
import { native, modifier, revealLabel } from './platform'
import type { Editor } from '@tiptap/core'
import { count, richCount, sourceCount } from './count'
import { memo, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react'
import { ArrowUpRight, FileQuestion, FileText, X, AlertCircle, Copy, RotateCcw } from 'lucide-react'
import { base, errorText, ext, external, isHtml, isNote, relativePath, untitled } from './files'
import { HtmlControls, HtmlPreview } from './HtmlPreview'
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
  sync?: React.ReactNode
  find?: FindRequest
  closeFind: () => void
  remember: () => void
  attachments: AttachmentLocation
}

function formatSize(size: number) {
  return size >= 1048576
    ? (size / 1048576).toFixed(1) + ' MB'
    : size >= 1024
      ? Math.ceil(size / 1024) + ' KB'
      : size + ' B'
}

function showHeading(button: HTMLButtonElement, heading: Element) {
  const label = heading.textContent || '空标题'
  if (button.textContent !== label) button.textContent = label
}

const Outline = memo(function Outline({
  area,
  open,
  close,
}: {
  area: RefObject<HTMLDivElement | null>
  open: boolean
  close: () => void
}) {
  const [headings, set] = useState<Element[]>([])
  const buttons = useRef(new Map<Element, HTMLButtonElement>()).current
  useLayoutEffect(() => {
    const content = area.current
    if (!open || !content) {
      set((headings) => (headings.length ? [] : headings))
      return
    }
    const selector = 'h1,h2,h3,h4,h5,h6'
    const update = () => set([...content.querySelectorAll(selector)])
    const hasHeading = (node: Node) =>
      node instanceof Element && (node.matches(selector) || node.querySelector(selector))
    update()
    const watch = new MutationObserver((records) => {
      // Only a structural change needs a new outline. Typing updates one label.
      const changed = new Set<Element>()
      for (const { target, addedNodes, removedNodes } of records) {
        if ([...addedNodes, ...removedNodes].some(hasHeading)) return update()
        const parent = target instanceof Element ? target : target.parentElement
        const heading = parent?.closest(selector)
        if (heading) changed.add(heading)
      }
      for (const heading of changed) {
        const button = buttons.get(heading)
        if (button) showHeading(button, heading)
      }
    })
    watch.observe(content, { childList: true, subtree: true, characterData: true })
    return () => watch.disconnect()
  }, [area, open, buttons])
  return (
    <aside className="outline" inert={!open}>
      <header>
        文档大纲
        <Tool label="收起大纲" icon={X} size={15} onClick={close} />
      </header>
      {!headings.length && <small>添加标题后会显示在这里</small>}
      {open &&
        headings.map((node, i) => (
          <button
            key={i}
            ref={(button) => {
              if (!button) return
              buttons.set(node, button)
              showHeading(button, node)
              return () => {
                buttons.delete(node)
              }
            }}
            style={{ paddingLeft: 8 + (Number(node.tagName[1]) - 1) * 12 }}
            onClick={() =>
              node.scrollIntoView({
                block: 'start',
                behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
              })
            }
          />
        ))}
    </aside>
  )
})

function NoteTitle({
  doc,
  ref,
  enter,
}: {
  doc: LocalDoc
  ref: RefObject<HTMLInputElement | null>
  enter: () => void
}) {
  useLayoutEffect(() => () => doc.setTitleFocus(false), [doc])
  return (
    <input
      className="note-title"
      aria-label="笔记标题"
      ref={ref}
      placeholder={untitled}
      readOnly={!doc.folder.rename}
      spellCheck={false}
      autoComplete="off"
      value={doc.title}
      onChange={(event) => doc.editTitle(event.currentTarget.value)}
      onFocus={() => doc.setTitleFocus(true)}
      onBlur={() => doc.setTitleFocus(false)}
      onCompositionStart={(event) => {
        event.stopPropagation()
        doc.titleComposing = true
      }}
      onCompositionEnd={(event) => {
        event.stopPropagation()
        doc.titleComposing = false
        doc.editTitle(event.currentTarget.value)
      }}
      onKeyDown={(event) => {
        if (doc.titleComposing || event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Escape') {
          event.preventDefault()
          doc.editTitle()
          event.currentTarget.blur()
        } else if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
          enter()
        }
      }}
    />
  )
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
  sync,
  attachments,
  find,
  closeFind,
  remember,
}: Props) {
  const { path, data } = doc
  const note = data.kind === 'text' && isNote(path)
  const html = data.kind === 'text' && isHtml(path)
  const [reload, setReload] = useState(0)
  const area = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLInputElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [editor, setEditor] = useState<Editor>()
  const mode = doc.mode
  const [limited, limit] = useState(doc.limited)
  const [view, setView] = useState<View>()
  const persist = useRef(remember)
  persist.current = remember
  const ed = useRef<Editor | null>(null)
  const source = useRef<ReturnType<typeof sourceEditor> | null>(null)
  const wasActive = useRef(active)
  useLayoutEffect(() => {
    // The editor knows the saved selection. Focusing its DOM node resets the caret.
    if (active && !wasActive.current && (resumeEditing || doc.focus)) {
      restoreRichFocus(ed.current)
      source.current?.focus()
      doc.focus = false
    } else if (!active && wasActive.current && area.current?.contains(document.activeElement)) {
      ;(document.activeElement as HTMLElement)?.blur()
    }
    wasActive.current = active
  }, [active, resumeEditing, doc])
  const changeMode = (m: Mode) => {
    if (html) closeFind()
    if (note && m !== 'source') {
      try {
        const protect = requiresPreview(doc.text)
        doc.limited = protect
        limit(protect)
        if (protect) m = 'preview'
      } catch {
        notify('这份文档无法渲染，请用源码编辑。')
        return
      }
    }
    doc.show(m)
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
    if (external(doc.path)) return notify('请在源码中插入相对路径，或打开所在文件夹后添加图片。')
    // Reserve names in insertion order, including rapid clipboard pastes.
    doc.uploads = doc.uploads
      .then(async () => {
        if (target.isDestroyed) return
        const image = await storeImage(doc.folder, doc.path, destination, file)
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
    const current: View = { area: el, mode }
    try {
      if (mode === 'source') {
        current.source = source.current = sourceEditor(el, doc)
      } else if (mode === 'preview') {
        if (note) {
          current.preview = preview.current!
          renderPreview(current.preview, doc)
        }
      } else {
        doc.upload = upload
        if (doc.rich && doc.rich.text === doc.text) {
          current.rich = doc.rich.editor
          current.rich.mount(el)
        } else {
          doc.rich?.editor.destroy()
          current.rich = richEditor(el, doc, (file) => doc.upload?.(file))
        }
        ed.current = current.rich
        setEditor(current.rich)
      }
      setView(current)
      const stop = trackPosition(doc, current, () => persist.current(), active && !doc.focusTitle)
      if (active && doc.focusTitle) {
        doc.focusTitle = false
        title.current?.focus()
        title.current?.select()
      }
      persist.current()
      return () => {
        stop()
        doc.composing = false
        doc.upload = undefined
        if (current.source) {
          doc.source = current.source.state
          current.source.destroy()
          source.current = null
        }
        if (current.rich) {
          const editor = current.rich
          // Let focus-based views close before Tiptap detaches the DOM listeners.
          editor.view.dom.blur()
          editor.unmount()
          doc.rich = { editor, text: doc.text }
          ed.current = null
          setEditor(undefined)
        }
      }
    } catch (error) {
      if (mode === 'source') {
        notify(errorText(error))
        return
      }
      notify('这份文档无法完整显示，已切换到源码编辑。')
      doc.show('source')
    }
  }, [doc, mode, html])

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

  const label = note ? 'Markdown' : html ? 'HTML' : ext(path).toUpperCase() || '文本'
  const length = useMemo(() => {
    if (mode === 'source') {
      const text = view?.source?.state.doc
      return text ? (note ? sourceCount(text) : text.lines) : 0
    }
    if (mode === 'rich') return editor ? richCount(editor) : 0
    return html ? doc.text.split('\n').length : count(doc.text)
  }, [doc, doc.revision, note, mode, editor, view])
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
      {active && !find && mode === 'rich' && editor && <Toolbar editor={editor} />}
      {find && view && view.mode === mode && (
        <FindBar doc={doc} views={view} request={find} close={closeFind} />
      )}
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
      <div className="work" data-doc={doc.id}>
        {data.kind === 'text' && (
          <div
            className={'area ' + mode + (html && mode === 'preview' ? ' html-preview' : '')}
            ref={area}
            onCompositionStart={() => (doc.composing = true)}
            onCompositionEnd={() => (doc.composing = false)}
            onClick={follow}
          >
            {note && (
              <NoteTitle
                doc={doc}
                ref={title}
                enter={() => {
                  ed.current?.view.focus()
                  source.current?.focus()
                }}
              />
            )}
            {mode === 'preview' &&
              (html ? (
                <HtmlPreview key={JSON.stringify([path, doc.interactive, reload])} doc={doc} />
              ) : (
                <div className="paper" ref={preview} />
              ))}
          </div>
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
            <span>{length.toLocaleString() + (note ? ' 字' : ' 行')}</span>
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
        {html && <HtmlControls doc={doc} change={changeMode} reload={() => setReload((n) => n + 1)} />}
        {data.kind !== 'other' ? <ZoomControls {...zoom} sync={sync} /> : sync}
      </footer>
    </>
  )
}
