import { Extension } from '@tiptap/core'
import { DOMSerializer, type Node } from '@tiptap/pm/model'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView, type NodeViewConstructor } from '@tiptap/pm/view'
import type { Marked } from 'marked'
import { NoteLexer } from './noteLexer'

type Result = { svg: string; width: number } | { error: string }
let renderer: HTMLIFrameElement | undefined
let queue = Promise.resolve()

// Mermaid measures labels in a real document. Keep that document isolated from
// both the editor and the native bridge, and return only static image data.
function render(text: string, dark: boolean) {
  return new Promise<Result>((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const timer = window.setTimeout(() => {
      renderer?.remove()
      renderer = undefined
      port1.close()
      resolve({ error: '绘制超时，已保留 Mermaid 源码' })
    }, 15000)
    port1.onmessage = ({ data }) => {
      clearTimeout(timer)
      port1.close()
      resolve(data)
    }
    const send = () => renderer?.contentWindow?.postMessage({ text, dark }, '*', [port2])
    if (renderer) return send()
    renderer = document.createElement('iframe')
    renderer.className = 'diagram-renderer'
    renderer.sandbox.add('allow-scripts')
    renderer.setAttribute('aria-hidden', 'true')
    renderer.tabIndex = -1
    renderer.src = './mermaid.html'
    renderer.addEventListener('load', send, { once: true })
    document.body.append(renderer)
  })
}

const redraw = new WeakMap<Element, () => void>()
new MutationObserver(() => {
  for (const el of document.querySelectorAll('.diagram')) redraw.get(el)?.()
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

function diagram(pre: HTMLElement, edit?: () => void) {
  const dom = document.createElement('div')
  dom.className = 'diagram'
  const output = document.createElement(edit ? 'button' : 'div')
  output.className = 'diagram-output'
  output.contentEditable = 'false'
  if (edit) {
    output.title = '点击编辑 Mermaid 源码'
    output.setAttribute('aria-label', '编辑 Mermaid 源码')
    output.onmousedown = (event) => event.preventDefault()
    output.onclick = edit
  }
  const img = new Image()
  img.alt = 'Mermaid 图表'
  img.draggable = false
  const status = document.createElement('span')
  output.append(img, status)
  dom.append(output, pre)

  let current: { text: string; dark: boolean } | undefined
  let revision = 0
  function show(text: string, print = false) {
    const dark = !print && document.documentElement.dataset.theme === 'dark'
    if (text === current?.text && dark === current.dark) return
    current = { text, dark }
    const request = ++revision
    if (!print) redraw.set(dom, () => show(text))
    status.textContent = '正在绘制图表…'
    dom.dataset.state = 'loading'
    // Mermaid configuration is shared. Finish each render before changing the theme.
    queue = queue
      .then(async () => {
        if (request !== revision || (!print && !dom.isConnected)) return
        const result = await render(text, dark)
        if (request !== revision) return
        if ('svg' in result) {
          if (result.width > 0) img.width = result.width
          else img.removeAttribute('width')
          img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(result.svg)
          await img.decode()
          if (request !== revision) return
          dom.dataset.state = 'ready'
          status.textContent = ''
        } else {
          dom.dataset.state = 'error'
          status.textContent = result.error
        }
      })
      .catch(() => {
        if (request !== revision) return
        dom.dataset.state = 'error'
        status.textContent = '无法显示图表，已保留 Mermaid 源码'
      })
    return queue
  }
  return {
    dom,
    show,
    destroy() {
      revision++
    },
  }
}

const language = /^mermaid(?:\s|$)/i

export function previewDiagrams(parser: Marked) {
  const sources: string[] = []
  const prefix = 'znote-diagram-' + crypto.randomUUID() + '-'
  parser.use({
    renderer: {
      code(token) {
        if (!language.test(token.lang ?? '')) return false
        const index = sources.push(token.text) - 1
        return '<div title="' + prefix + index + '"></div>'
      },
    },
  })
  return (fragment: DocumentFragment, print: boolean) =>
    Array.from(fragment.querySelectorAll<HTMLElement>('div[title^="' + prefix + '"]'), (slot) => {
      const source = sources[Number(slot.title.slice(prefix.length))]
      const pre = document.createElement('pre')
      pre.textContent = source
      const block = diagram(pre)
      slot.replaceWith(block.dom)
      return block.show(source, print)
    })
}

export const isDiagram = (node: Node) => node.type.name === 'codeBlock' && language.test(node.attrs.language)

const codeBlock: NodeViewConstructor = (node, view, getPos, decorations) => {
  // Keep the code block itself as the editable content, so copy, history and
  // Markdown serialization always operate on the original source.
  const spec = DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node))
  if (!isDiagram(node)) return spec
  const block = diagram(spec.dom, () => {
    const pos = getPos()
    if (pos === undefined) return
    const { tr } = view.state
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)))
    view.focus()
  })
  const done = document.createElement('button')
  done.textContent = '查看图表'
  done.title = '查看图表 (Esc)'
  done.contentEditable = 'false'
  done.className = 'diagram-done'
  done.onmousedown = (event) => event.preventDefault()
  done.onclick = () => view.dom.blur()
  block.dom.prepend(done)
  function update(next: Node, marks: readonly Decoration[]) {
    if (!node.sameMarkup(next)) return false
    if (!marks.some((mark) => mark.spec.editing)) void block.show(next.textContent)
    return true
  }
  update(node, decorations)
  return {
    dom: block.dom,
    contentDOM: spec.contentDOM,
    update,
    destroy: block.destroy,
    stopEvent: (event) => event.target instanceof Element && !!event.target.closest('button'),
    ignoreMutation: (change) => change.type !== 'selection' && !spec.contentDOM!.contains(change.target),
  }
}

function pasteDiagram(view: EditorView, event: ClipboardEvent) {
  const { selection, schema } = view.state
  const { $from } = selection
  if (!selection.empty || $from.parent.type !== schema.nodes.paragraph || $from.parent.content.size)
    return false
  const text = event.clipboardData?.getData('text/plain').trim()
  const fence = text?.match(/^(`{3,}|~{3,})[ \t]*mermaid\b/i)?.[1]
  if (!text || !fence || !text.endsWith('\n' + fence)) return false
  // A mixed paste or a second fence belongs to the normal paste handler.
  const [token, more] = new NoteLexer().lex(text)
  if (more || token.type !== 'code' || !language.test(token.lang ?? '') || !token.text) return false
  const type = schema.nodes.codeBlock
  const index = $from.index(-1)
  if (!$from.node(-1).canReplaceWith(index, index, type)) return false
  const block = type.create({ language: token.lang }, schema.text(token.text))
  // Keep the existing paragraph for typing. Chromium can retain a stale
  // insertion point when the same empty DOM paragraph moves below a block.
  const tr = view.state.tr.insert($from.before(), block)
  view.dispatch(tr.setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView())
  const { node, offset } = view.domAtPos(view.state.selection.head)
  view.dom.ownerDocument.getSelection()?.collapse(node, offset)
  return true
}

export const diagrams = Extension.create({
  name: 'diagrams',
  addProseMirrorPlugins() {
    const { editor } = this
    return [
      new Plugin({
        props: {
          nodeViews: { codeBlock },
          handlePaste: pasteDiagram,
          decorations({ doc, selection }) {
            const { $head } = selection
            if (!editor.isFocused || !isDiagram($head.parent)) return null
            return DecorationSet.create(doc, [
              Decoration.node($head.before(), $head.after(), { class: 'editing-diagram' }, { editing: true }),
            ])
          },
          handleKeyDown(view, event) {
            if (event.key !== 'Escape' || view.composing || !isDiagram(view.state.selection.$head.parent))
              return false
            view.dom.blur()
            return true
          },
        },
      }),
    ]
  },
})
