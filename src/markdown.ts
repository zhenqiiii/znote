import { Editor, Mark } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import Image from '@tiptap/extension-image'
import Placeholder from '@tiptap/extension-placeholder'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { resolveImage } from './files'
import type { LocalDoc } from './document'

const palette = /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([\d\s.,%/+-]+\))$/i
const styles: Record<string, RegExp> = {
  color: palette,
  'background-color': palette,
  'font-size': /^(?:\d{1,2}(?:\.\d+)?(?:px|em|rem)|\d{1,3}%)$/,
  'font-weight': /^(?:bold|normal|[1-9]00)$/,
  'font-style': /^(?:italic|normal)$/,
  'text-decoration': /^(?:underline|line-through|none)$/,
  'text-align': /^(?:left|right|center|justify)$/,
}
export function cleanStyle(raw: string) {
  const rules = raw
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  const safe: string[] = []
  for (const rule of rules) {
    const at = rule.indexOf(':')
    const prop = rule.slice(0, at).trim().toLowerCase()
    const value = rule.slice(at + 1).trim()
    if (at <= 0 || !Object.hasOwn(styles, prop) || !styles[prop].test(value) || !CSS.supports(prop, value))
      return ''
    safe.push(prop + ': ' + value)
  }
  return safe.join('; ')
}

function inlineHTML(tag: 'span' | 'mark') {
  const name = tag === 'span' ? 'ink' : 'highlight'
  const token = /^<(span|mark)(?:\s+style=["']([^"']*)["'])?\s*>([\s\S]+?)<\/\1>/i
  return Mark.create({
    name,
    addAttributes: () => ({
      style: { default: '', parseHTML: (el) => cleanStyle(el.getAttribute('style') || '') },
    }),
    parseHTML: () => [{ tag }],
    renderHTML: ({ mark }) => [tag, { style: cleanStyle(mark.attrs.style) }, 0],
    renderMarkdown(node, h) {
      const css = cleanStyle(node.attrs?.style || '')
      return '<' + tag + (css ? ' style="' + css + '"' : '') + '>' + h.renderChildren(node) + '</' + tag + '>'
    },
    markdownTokenizer: {
      name,
      level: 'inline',
      start: (src) => src.toLowerCase().indexOf('<' + tag),
      tokenize(src, _, h) {
        const match = token.exec(src)
        if (!match || match[1].toLowerCase() !== tag) return
        return {
          type: name,
          raw: match[0],
          style: cleanStyle(match[2] || ''),
          tokens: h.inlineTokens(match[3]),
        }
      },
    },
    parseMarkdown: (t, h) => h.applyMark(name, h.parseInline(t.tokens || []), { style: t.style }),
  })
}

// Preserve front matter verbatim and keep richer HTML or unsupported Markdown in source mode.
export function splitNote(text: string) {
  const header = text.match(/^---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n+|$)/)?.[0] ?? ''
  return { header, body: text.slice(header.length) }
}

export function requiresPreview(text: string) {
  const { body } = splitNote(text)
  if (/^ {0,3}\[[^\]\n]+\]:|^\+\+\+$|^\$\$|!?(?:\[\[.+?\]\])/m.test(body)) return true
  let unsupported = false
  const stack: string[] = []
  const tokens = marked.lexer(body)
  marked.walkTokens(tokens, (item) => {
    // The WYSIWYG image node is a block. Never drop images embedded in a line.
    if (
      'tokens' in item &&
      item.tokens?.some((t) => t.type === 'image') &&
      (item.type !== 'paragraph' || item.tokens.length !== 1)
    )
      unsupported = true
    if (item.type === 'image' && /\s/.test(item.href)) unsupported = true
    if (item.type !== 'html') return
    const tag = item.raw.trim()
    if (/^<br\s*\/?>$/i.test(tag)) return
    const close = /^<\/(span|mark|u)>$/i.exec(tag)
    if (close) {
      if (stack.pop() !== close[1].toLowerCase()) unsupported = true
      return
    }
    const open = /^<(span|mark|u)(?:\s+style=["']([^"']*)["'])?\s*>$/i.exec(tag)
    if (!open || (open[2] && (!cleanStyle(open[2]) || open[1] === 'u'))) {
      unsupported = true
      return
    }
    const name = open[1].toLowerCase()
    if (stack.includes(name)) unsupported = true
    stack.push(name)
  })
  return unsupported || stack.length > 0
}

export function fillImage(el: HTMLImageElement, src: string, doc: LocalDoc) {
  el.alt ||= src
  el.removeAttribute('src')
  el.classList.add('missing')
  el.title = src
  void resolveImage(doc.folder, doc.path, src)
    .then((uri) => {
      if (uri) {
        el.src = uri
        el.classList.remove('missing')
      }
    })
    .catch(() => {})
}

export function renderPreview(el: HTMLElement, doc: LocalDoc) {
  const html = marked.parse(splitNote(doc.text).body, { async: false })
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'p',
      'br',
      'blockquote',
      'ul',
      'li',
      'ol',
      'span',
      'div',
      'b',
      'i',
      'em',
      'strong',
      's',
      'strike',
      'mark',
      'u',
      'del',
      'code',
      'pre',
      'hr',
      'table',
      'thead',
      'th',
      'tbody',
      'tr',
      'td',
      'a',
      'img',
      'sup',
      'sub',
      'kbd',
      'details',
      'summary',
      'input',
    ],
    ALLOWED_ATTR: ['style', 'src', 'href', 'alt', 'title', 'type', 'checked', 'start', 'colspan', 'rowspan'],
    ALLOW_DATA_ATTR: false,
  })
  if (!fragment) throw new Error('无法预览这篇笔记，请切换到源码。')
  fragment
    .querySelectorAll('[style]')
    .forEach((node) => node.setAttribute('style', cleanStyle(node.getAttribute('style') || '')))
  fragment.querySelectorAll('input').forEach((el) => {
    el.type = 'checkbox'
    el.disabled = true
  })
  fragment.querySelectorAll('img').forEach((img) => fillImage(img, img.getAttribute('src') || '', doc))
  el.replaceChildren(fragment)
}

export function richEditor(element: HTMLElement, doc: LocalDoc, upload: (file: File) => void) {
  const { header, body } = splitNote(doc.text)
  const trailing = body.endsWith('\n') ? '\n' : ''
  const photo = Image.extend({
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement('img')
        dom.alt = node.attrs.alt || ''
        fillImage(dom, node.attrs.src || '', doc)
        return { dom }
      }
    },
  })
  return new Editor({
    element,
    extensions: [
      StarterKit.configure({
        link: { openOnClick: false, autolink: false, enableClickSelection: true },
        trailingNode: false,
      }),
      inlineHTML('span'),
      inlineHTML('mark'),
      TaskList,
      TaskItem.configure({ nested: true, a11y: { checkboxLabel: (node) => '待办事项 ' + node.textContent } }),
      TableKit,
      photo,
      Placeholder.configure({
        placeholder: '开始写笔记…',
        showOnlyCurrent: false,
        showOnlyWhenEditable: true,
      }),
      Markdown,
    ],
    content: body,
    contentType: 'markdown',
    editorProps: {
      attributes: { class: 'paper', spellcheck: 'false', 'aria-label': '笔记正文' },
      handleKeyDown(view, event) {
        // Cmd+arrow at a line boundary must not select an adjacent image.
        const { empty, $head } = view.state.selection
        if (!empty || !event.metaKey || event.shiftKey || !$head.parent.isTextblock) return false
        return (
          (event.key === 'ArrowRight' && $head.parentOffset === $head.parent.content.size) ||
          (event.key === 'ArrowLeft' && $head.parentOffset === 0)
        )
      },
      transformPastedHTML: (html) =>
        DOMPurify.sanitize(html, {
          FORBID_TAGS: ['img', 'style', 'svg', 'math', 'video', 'audio', 'iframe'],
        }),
      handlePaste(_, event) {
        const image = event.clipboardData?.files[0]
        if (image?.type.startsWith('image/')) {
          upload(image)
          return true
        }
        return false
      },
      handleDrop(_, event) {
        const file = event.dataTransfer?.files[0]
        if (!file) return false
        upload(file)
        return true
      },
    },
    onUpdate: ({ editor }) => {
      const text = editor.getMarkdown()
      doc.edit(header + text + (text && !text.endsWith('\n') ? trailing : ''))
    },
  })
}
