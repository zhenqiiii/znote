import { sourceSearch } from './search'
import { EditorState, type Extension } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLineGutter, drawSelection } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { syntaxHighlighting, HighlightStyle, bracketMatching, indentOnInput } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import { markdown } from '@codemirror/lang-markdown'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { json } from '@codemirror/lang-json'
import { css } from '@codemirror/lang-css'
import { ext, isNote } from './files'
import type { LocalDoc } from './document'

// CSS variables let an open CodeMirror view keep its selection and undo history.
const syntax = HighlightStyle.define([
  { tag: [t.meta, t.comment], color: 'var(--muted)' },
  { tag: t.link, textDecoration: 'underline' },
  { tag: t.heading, fontWeight: 'bold', color: 'var(--active)' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.keyword, t.tagName, t.local(t.variableName)], color: 'var(--syntax-keyword)' },
  { tag: [t.literal, t.url, t.typeName, t.inserted], color: 'var(--accent)' },
  { tag: [t.string, t.deleted, t.regexp, t.escape], color: 'var(--syntax-string)' },
  { tag: [t.definition(t.variableName), t.propertyName, t.attributeName], color: 'var(--syntax-name)' },
  { tag: t.invalid, color: 'var(--error)' },
])

function language(path: string): Extension {
  if (isNote(path)) return markdown()
  switch (ext(path)) {
    case 'py':
      return python()
    case 'js':
    case 'mjs':
    case 'jsx':
    case 'tsx':
    case 'ts':
      return javascript({ typescript: /tsx?$/.test(path), jsx: path.endsWith('x') })
    case 'html':
    case 'htm':
      return html()
    case 'json':
      return json()
    case 'css':
      return css()
    default:
      return []
  }
}

export function sourceEditor(element: HTMLElement, doc: LocalDoc) {
  if (doc.source && doc.source.doc.toString() === doc.text)
    return new EditorView({ parent: element, state: doc.source })
  return new EditorView({
    parent: element,
    doc: doc.text,
    extensions: [
      sourceSearch,
      lineNumbers(),
      highlightActiveLineGutter(),
      history(),
      drawSelection(),
      bracketMatching(),
      indentOnInput(),
      EditorState.tabSize.of(2),
      EditorView.lineWrapping,
      language(doc.path),
      syntaxHighlighting(syntax),
      EditorView.contentAttributes.of({ 'aria-label': '源码编辑器', spellcheck: 'false' }),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      EditorView.updateListener.of((e) => {
        if (!e.docChanged) return
        const text = e.state.doc
        doc.edit(() => text.toString())
      }),
    ],
  })
}
