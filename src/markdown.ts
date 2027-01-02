import { richSearch } from './search'
import { Editor, Extension, InputRule, Mark, isNodeEmpty, wrappingInputRule } from '@tiptap/core'
import { findClusterBreak } from '@codemirror/state'
import { lift, setBlockType, splitBlockAs } from '@tiptap/pm/commands'
import { closeHistory } from '@tiptap/pm/history'
import { liftListItem } from '@tiptap/pm/schema-list'
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { canSplit, liftTarget } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import { HardBreak } from '@tiptap/extension-hard-break'
import StarterKit from '@tiptap/starter-kit'
import { NoteLexer, noteMarkdown } from './noteLexer'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import Placeholder from '@tiptap/extension-placeholder'
import { Marked, marked } from 'marked'
import DOMPurify from 'dompurify'
import { fillImage, isSizedImage, noteImage } from './noteImage'
import { paletteAttributes } from './noteColors'
import { formulaNode, previewMath } from './formulas'
import { diagrams, isDiagram, previewDiagrams } from './diagrams'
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
    // Put the color outside Markdown emphasis when both cover the same text.
    priority: 110,
    addAttributes: () => ({
      style: { default: '', parseHTML: (el) => cleanStyle(el.getAttribute('style') || '') },
    }),
    parseHTML: () => [{ tag }],
    renderHTML: ({ mark }) => {
      const style = cleanStyle(mark.attrs.style)
      return [tag, { style, ...paletteAttributes(style) }, 0]
    },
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

// One mark keeps the two positions mutually exclusive. Typing after an
// exponent or index resumes on the baseline.
const textPosition = Mark.create({
  name: 'textPosition',
  priority: 105,
  inclusive: false,
  addAttributes: () => ({ tag: { default: 'sup', rendered: false } }),
  parseHTML: () => [
    { tag: 'sup', attrs: { tag: 'sup' } },
    { tag: 'sub', attrs: { tag: 'sub' } },
  ],
  renderHTML: ({ mark }) => [mark.attrs.tag === 'sub' ? 'sub' : 'sup', 0],
  renderMarkdown(node, h) {
    const tag = node.attrs?.tag === 'sub' ? 'sub' : 'sup'
    return '<' + tag + '>' + h.renderChildren(node) + '</' + tag + '>'
  },
  markdownTokenizer: {
    name: 'textPosition',
    level: 'inline',
    start: (src) => src.search(/<(?:sup|sub)\s*>/i),
    tokenize(src, _, h) {
      const match = /^<(sup|sub)\s*>([\s\S]+?)<\/\1>/i.exec(src)
      if (!match) return
      return {
        type: 'textPosition',
        raw: match[0],
        tag: match[1].toLowerCase(),
        tokens: h.inlineTokens(match[2]),
      }
    },
  },
  parseMarkdown: (t, h) => h.applyMark('textPosition', h.parseInline(t.tokens || []), { tag: t.tag }),
})

// Preserve front matter verbatim and keep richer HTML or unsupported Markdown in source mode.
export function splitNote(text: string) {
  const header = text.match(/^---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n+|$)/)?.[0] ?? ''
  return { header, body: text.slice(header.length) }
}

export function requiresPreview(text: string) {
  const { body } = splitNote(text)
  const special = /^ {0,3}\[[^\]\n]+\]:|^\+\+\+$|\[\[.+?\]\]/m
  const checkSyntax = special.test(body)
  if (!checkSyntax && !body.includes('![') && !body.includes('<')) return false
  let unsupported = false
  const stack: string[] = []
  const tokens = new NoteLexer().lex(body)
  // A Mermaid subroutine such as A[[步骤]] is code, not a wiki link.
  if (checkSyntax && tokens.some((t) => t.type !== 'code' && special.test(t.raw))) return true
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
    if (item.block && isSizedImage(tag)) return
    if (/^<br\s*\/?>$/i.test(tag)) return
    const close = /^<\/(span|mark|u|sup|sub)>$/i.exec(tag)
    if (close) {
      if (stack.pop() !== close[1].toLowerCase()) unsupported = true
      return
    }
    const open =
      /^<(span|mark)(?:\s+style=["']([^"']*)["'])?\s*>$/i.exec(tag) ?? /^<(u|sup|sub)\s*>$/i.exec(tag)
    if (!open || (open[2] && !cleanStyle(open[2]))) {
      unsupported = true
      return
    }
    const name = open[1].toLowerCase()
    // Nested positions cannot be represented by a single textPosition mark.
    if (
      stack.includes(name) ||
      (name === 'sup' && stack.includes('sub')) ||
      (name === 'sub' && stack.includes('sup'))
    )
      unsupported = true
    stack.push(name)
  })
  return unsupported || stack.length > 0
}

export function renderPreview(el: HTMLElement, doc: LocalDoc, images = true) {
  const body = splitNote(doc.text).body
  const math = /\$|\\[([]/.test(body) ? previewMath() : undefined
  const parser = math?.parser ?? new Marked()
  const charts = images && /mermaid/i.test(body) ? previewDiagrams(parser) : undefined
  const tokens = new NoteLexer(parser.defaults).lex(body)
  const html = parser.parser(tokens)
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
    ADD_ATTR: (attribute, tag) => tag === 'img' && attribute === 'width',
    ALLOW_DATA_ATTR: false,
  })
  if (!fragment) throw new Error('无法预览这篇笔记，请切换到源码。')
  fragment.querySelectorAll('[style]').forEach((node) => {
    const style = cleanStyle(node.getAttribute('style') || '')
    node.setAttribute('style', style)
    for (const [key, value] of Object.entries(paletteAttributes(style))) node.setAttribute(key, value)
  })
  fragment.querySelectorAll('input').forEach((el) => {
    el.type = 'checkbox'
    el.disabled = true
  })
  const ready = images
    ? Array.from(fragment.querySelectorAll('img'), (img) =>
        fillImage(img, img.getAttribute('src') || '', doc),
      )
    : []
  math?.fill(fragment)
  const rendered = charts?.(fragment, el.id === 'print-note') ?? []
  el.replaceChildren(fragment)
  return Promise.all([...ready, ...rendered])
}

const afterQuote = new PluginKey<boolean>('afterChineseQuote')
const chineseQuote = Extension.create({
  name: 'chineseQuote',
  addInputRules() {
    const wrap = wrappingInputRule({
      find: /^》[ \u00a0\u3000]?$/,
      type: this.editor.schema.nodes.blockquote,
    })
    return [
      new InputRule({
        find: wrap.find,
        handler(props) {
          const { state, range, match } = props
          const start = state.doc.resolve(range.from)
          const { paragraph, heading } = state.schema.nodes
          const bareMarker = match[0] === '》'
          const emptyLine = start.end() === range.to
          // Before existing text, wait for a space just like the Markdown shortcut.
          if (start.parentOffset || (bareMarker && !emptyLine)) return null
          if (start.parent.type !== paragraph && start.parent.type !== heading) return null
          if (emptyLine && start.parent.type === heading) props.commands.setParagraph()
          if (wrap.handler(props) === null) return null
          state.tr.setMeta(afterQuote, bareMarker)
        },
      }),
    ]
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: afterQuote,
        state: {
          init: () => false,
          apply(tr, pending) {
            return (
              tr.getMeta(afterQuote) ?? (pending && !tr.docChanged && !tr.selectionSet && !tr.getMeta('blur'))
            )
          },
        },
        props: {
          // Accept the optional space in “》 ” without indenting the quote.
          handleTextInput(view, from, to, text, insert) {
            if (
              view.composing ||
              from !== to ||
              !afterQuote.getState(view.state) ||
              !/^[ \u00a0\u3000]/.test(text)
            )
              return false
            // WebKit can deliver the space and the first words in one edit.
            const tr = text.length === 1 ? view.state.tr : insert().delete(from, from + 1)
            view.dispatch(tr.setMeta(afterQuote, false))
            return true
          },
        },
      }),
    ]
  },
})

// A physical newline can end a heading or start a new Markdown list item.
// Keep explicit breaks in those blocks inline, even at the start of a line.
const noteBreak = HardBreak.extend({
  renderMarkdown: (_node, _helpers, ctx) => (ctx.level > 0 || ctx.parentType === 'heading' ? '<br>' : '  \n'),
  addCommands() {
    const insertBreak = this.parent?.().setHardBreak?.()
    if (!insertBreak) return {}
    return {
      setHardBreak: () => (props) => {
        const { editor, tr } = props
        const inList = editor.isActive('listItem') || editor.isActive('taskItem')
        if (!insertBreak(props)) return false
        // A line break continues the current item, but new typing starts plain.
        if (inList && props.dispatch) tr.setStoredMarks([])
        return true
      },
    }
  },
})

function breakTextBlock(editor: Editor, soft: boolean) {
  const { state, view } = editor
  const {
    selection,
    schema: { nodes },
  } = state
  const { $from, $to } = selection
  if (soft && selection instanceof NodeSelection && selection.node.type === nodes.image) {
    // An inline break would replace the selected image. Start a paragraph after it.
    const index = $to.index()
    if (!$to.parent.canReplaceWith(index, index, nodes.paragraph)) return true
    const tr = closeHistory(state.tr).insert($to.pos, nodes.paragraph.create())
    tr.setSelection(TextSelection.create(tr.doc, $to.pos + 1))
    view.dispatch(tr.scrollIntoView())
    return true
  }
  if (!(selection instanceof TextSelection) || !$from.sameParent($to)) return false
  const heading = $from.parent.type === nodes.heading
  if (!heading && $from.parent.type !== nodes.paragraph) return false
  if (soft) return editor.commands.setHardBreak()

  if ($from.depth >= 3 && $from.node(-2).type === nodes.orderedList) {
    if ($from.node(-1).childCount === 1 && isNodeEmpty($from.parent, { ignoreWhitespace: true })) {
      // Move the paragraph out of nested lists without creating a parent number.
      const tr = state.tr.delete($from.start(), $from.end())
      let range = tr.selection.$from.blockRange()
      while (range?.parent.type === nodes.listItem && range.$from.node(-2).type === nodes.orderedList) {
        const target = liftTarget(range)
        if (target === null) break
        tr.lift(range, target)
        range = tr.selection.$from.blockRange()
      }
      view.dispatch(tr.scrollIntoView())
      return true
    }
    if (heading || !$from.parent.content.size) {
      // A heading or an empty paragraph inside a larger item still starts a new item.
      const tr = state.tr.deleteSelection()
      const types = [null, { type: nodes.paragraph }]
      if (!canSplit(tr.doc, tr.selection.from, 2, types)) return false
      view.dispatch(tr.split(tr.selection.from, 2, types).setStoredMarks([]).scrollIntoView())
      return true
    }
  }

  // Clear only the typing marks, even when the text after the split is styled.
  // Clearing marks on the content itself would also strip the original suffix.
  const wrapper = $from.node(-1).type
  if (wrapper === nodes.listItem || wrapper === nodes.taskItem) {
    return editor.commands.command(({ commands, tr }) => {
      if (!commands.splitListItem(wrapper)) return false
      tr.setStoredMarks([])
      return true
    })
  }
  const splitHeading = heading && $from.parentOffset > 0 && $to.parentOffset < $to.parent.content.size
  if (!splitHeading && !state.storedMarks?.length && !$from.marks().length && !$to.nodeAfter?.marks.length)
    return false
  const split = splitBlockAs(() => (splitHeading ? { type: nodes.paragraph } : null))
  return split(state, (tr) => view.dispatch(tr.setStoredMarks([])))
}

function backspaceInBlock(editor: Editor) {
  const { view, state } = editor
  const {
    selection,
    schema: { nodes },
  } = state
  if (!view.editable || view.composing || !(selection instanceof TextSelection)) return false
  const cursor = selection.$cursor
  if (!cursor?.parent.isTextblock) return false
  const block = cursor.parent
  const wrapper = cursor.node(-1).type
  const styled = block.type === nodes.heading || block.type === nodes.codeBlock
  const list = wrapper === nodes.listItem || wrapper === nodes.taskItem
  if (!styled && !(block.type === nodes.paragraph && (list || wrapper === nodes.blockquote))) return false

  // Preserve the shortcut for reverting a freshly typed Markdown marker.
  if (editor.can().undoInputRule()) return editor.commands.undoInputRule()
  const text = cursor.nodeBefore?.text
  if (text) {
    // Delete one visible character, even when the last one is a compound emoji.
    const from = cursor.pos - text.length + findClusterBreak(text, text.length, false)
    const tr = state.tr.delete(from, cursor.pos)
    const marks = state.doc.resolve(from).marksAcross(cursor)
    if (marks) tr.ensureMarks(marks)
    view.dispatch(tr.scrollIntoView())
    return true
  }
  // Only an already empty block can lose its style. Leave inline nodes and
  // the start of a nonempty line to the editor's normal key bindings.
  if (block.content.size || (list && !styled && cursor.index(-1) !== 0)) return false
  const exit = styled ? setBlockType(nodes.paragraph) : list ? liftListItem(wrapper) : lift
  return exit(state, (tr) => view.dispatch(closeHistory(tr)))
}

const editingShortcuts = Extension.create({
  name: 'editingShortcuts',
  priority: 110,
  addKeyboardShortcuts() {
    const { editor } = this
    return {
      Backspace: () => backspaceInBlock(editor),
      Enter: () => breakTextBlock(editor, false),
      'Shift-Enter': () => breakTextBlock(editor, true),
      'Mod-l': () => !editor.isActive('codeBlock') && editor.commands.toggleTaskList(),
    }
  },
})

function handlePaperClick(view: EditorView, area: HTMLElement, event: MouseEvent) {
  const { dom, state } = view
  if (event.target !== dom || view.composing) return false
  const bounds = dom.getBoundingClientRect()
  const style = getComputedStyle(dom)
  const scale = Number(document.documentElement.style.zoom) || 1
  const left = bounds.left + parseFloat(style.paddingLeft) * scale
  const right = bounds.right - parseFloat(style.paddingRight) * scale
  // Outside a table both WebKit and Chromium can report the start of the
  // entire table. Hit-test just inside the text column at the clicked height.
  const { clientX: x, clientY: y } = event
  const edge = x < left ? left + 2 : x > right ? right - 2 : x
  let top = y
  if (edge !== x) {
    const cell = dom.ownerDocument.elementFromPoint(edge, y)?.closest('td,th')
    if (cell?.firstElementChild && cell.lastElementChild) {
      // Padding belongs to the same cell, even at the border between rows.
      const first = cell.firstElementChild.getBoundingClientRect()
      const last = cell.lastElementChild.getBoundingClientRect()
      top = Math.max(first.top + 2, Math.min(last.bottom - 2, y))
    }
  }
  const hit = view.posAtCoords({ left: edge, top })
  if (!hit) return false
  const point = state.doc.resolve(hit.pos)
  const cursor = TextSelection.between(point, point, hit.affinity)
  if (!(cursor instanceof TextSelection)) return false
  const caret = view.coordsAtPos(cursor.head, hit.affinity || 1)
  const visible = area.getBoundingClientRect()
  // Keep normal selection and dragging when the editor found the same visible line.
  if (
    caret.top >= visible.top &&
    caret.bottom <= visible.bottom &&
    (edge === x || view.posAtCoords({ left: x, top: y })?.pos === hit.pos)
  )
    return false

  event.preventDefault()
  if (caret.bottom > visible.top && caret.top < visible.bottom) {
    const selection = event.shiftKey ? TextSelection.between(state.selection.$anchor, cursor.$head) : cursor
    view.dispatch(state.tr.setSelection(selection).setMeta('pointer', true))
  }
  return true
}

export function richEditor(element: HTMLElement, doc: LocalDoc, upload: (file: File) => void) {
  const original = doc.text
  const { header, body } = splitNote(original)
  const trailing = body.endsWith('\n') ? '\n' : ''
  const editor = new Editor({
    element,
    extensions: [
      StarterKit.configure({
        hardBreak: false,
        link: { openOnClick: false, autolink: false, enableClickSelection: true },
        trailingNode: false,
      }),
      noteBreak,
      editingShortcuts,
      chineseQuote,
      formulaNode(true),
      formulaNode(false),
      diagrams,
      richSearch,
      inlineHTML('span'),
      inlineHTML('mark'),
      textPosition,
      TaskList,
      TaskItem.configure({ nested: true, a11y: { checkboxLabel: (node) => '待办事项 ' + node.textContent } }),
      TableKit,
      noteImage(doc),
      Placeholder.configure({
        placeholder: ({ node }) => (node.type.name === 'heading' ? '标题' : '开始写笔记…'),
        showOnlyCurrent: false,
        showOnlyWhenEditable: true,
      }),
      noteMarkdown(),
    ],
    content: body,
    contentType: 'markdown',
    editorProps: {
      attributes: { class: 'paper', spellcheck: 'false', 'aria-label': '笔记正文' },
      handleDOMEvents: {
        keydown(_view, event) {
          // WebKit sends the IME's final key after compositionend, with keyCode 229
          // but isComposing already false. Keep it out of all editor shortcuts
          // without cancelling the input method's own handling.
          return event.isComposing || event.keyCode === 229
        },
        mousedown(view, event) {
          if (event.button !== 0 || !view.editable) return false
          const area = view.dom.parentElement
          if (!area) return false
          // Focusing a collapsed diagram before resolving the click would expand
          // its source and move the text under the pointer.
          if (!view.hasFocus() && !isDiagram(view.state.selection.$head.parent)) {
            // WebKit can reveal the old caret despite preventScroll. Restore the viewport
            // before ProseMirror maps the click to a position in the document.
            const { scrollTop, scrollLeft } = area
            view.dom.focus({ preventScroll: true })
            if (area.scrollTop !== scrollTop) area.scrollTop = scrollTop
            if (area.scrollLeft !== scrollLeft) area.scrollLeft = scrollLeft
          }
          return handlePaperClick(view, area, event)
        },
        // WebKit can deliver an edit without a keydown just after IME input.
        beforeinput(view, event): boolean {
          if (event.isComposing || view.composing || !event.cancelable) return false
          if (event.inputType === 'deleteContentBackward') {
            if (!backspaceInBlock(editor)) return false
          } else {
            if (event.inputType !== 'insertParagraph' && event.inputType !== 'insertLineBreak') return false
            if (!breakTextBlock(editor, event.inputType === 'insertLineBreak')) return false
          }
          event.preventDefault()
          return true
        },
      },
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
      doc.edit(() => {
        // Cancelling composition or undoing every edit restores the original Markdown,
        // including empty headings and list markers the serializer would normalize.
        if (editor.state.doc.eq(initialDoc)) return original
        const text = editor.getMarkdown()
        return header + text + (text && !text.endsWith('\n') ? trailing : '')
      })
    },
  })
  const initialDoc = editor.state.doc
  return editor
}
