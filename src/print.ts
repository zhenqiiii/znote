import type { LocalDoc } from './document'
import { base } from './files'
import { renderPreview } from './markdown'
import { native, webview } from './platform'
import { literal } from './search'

export function renderedMatches(doc: LocalDoc, query: string) {
  const el = document.createElement('div')
  void renderPreview(el, doc, false)
  return [...(el.textContent ?? '').matchAll(literal(query))].length
}

export async function printNote(doc: LocalDoc, action: 'pdf' | 'print') {
  document.querySelector('#print-note')?.remove()
  const paper = document.createElement('article')
  paper.id = 'print-note'
  paper.className = 'paper'
  const remove = () => paper.remove()
  try {
    await renderPreview(paper, doc)
    for (const span of paper.querySelectorAll('[data-ink],[data-highlight]')) {
      span.removeAttribute('data-ink')
      span.removeAttribute('data-highlight')
    }
    document.body.append(paper)
    await document.fonts.ready
    if (!native) {
      window.print()
      return
    }
    const name = base(doc.path).replace(/\.[^.]+$/, '.pdf')
    // ShowPrintUI returns before the user closes the Windows print dialog.
    if (webview && action === 'print') window.addEventListener('afterprint', remove, { once: true })
    await native.postMessage({ action, name })
  } finally {
    if (!webview || action !== 'print') remove()
  }
}
