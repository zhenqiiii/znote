import { EditorState, type Extension } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLineGutter, drawSelection } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
  syntaxHighlighting,
  defaultHighlightStyle,
  bracketMatching,
  indentOnInput,
} from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { json } from '@codemirror/lang-json'
import { css } from '@codemirror/lang-css'
import { ext, isNote } from './files'
import type { LocalDoc } from './document'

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
  return new EditorView({
    parent: element,
    doc: doc.text,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      history(),
      drawSelection(),
      bracketMatching(),
      indentOnInput(),
      EditorState.tabSize.of(2),
      EditorView.lineWrapping,
      language(doc.path),
      syntaxHighlighting(defaultHighlightStyle),
      EditorView.contentAttributes.of({ 'aria-label': '源码编辑器', spellcheck: 'false' }),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      EditorView.updateListener.of((e) => {
        if (e.docChanged) doc.edit(e.state.doc.toString())
      }),
    ],
  })
}
