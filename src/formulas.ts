import { InputRule, Node } from '@tiptap/core'
import { Marked } from 'marked'
import katex from 'katex'
import 'katex/dist/katex.css'

// Recognize TeX before Markdown consumes its backslashes, asterisks and underscores.
// The normal Markdown lexer still owns code spans, fences and escaped dollars.
const inline = /^(\$(?!\$|\s)(?:\\[^\n]|[^\\$\n])+?(?<!\s)\$(?![\d$])|\\\((?:\\(?!\))[^\n]|[^\\\n])+?\\\))/
const block = /^ {0,3}(\$\$(?!\$)[\s\S]+?\$\$|\\\[[\s\S]+?\\\])[ \t]*(?=\n|$)/
const startInline = (s: string) => s.search(/\$|\\\(/)
const startBlock = (s: string) => s.search(/(?:^|\n) {0,3}(?:\$\$|\\\[)/)

function syntax(display: boolean) {
  const name = display ? 'blockFormula' : 'inlineFormula'
  const level: 'block' | 'inline' = display ? 'block' : 'inline'
  const start = display ? startBlock : startInline
  function tokenize(src: string) {
    const match = (display ? block : inline).exec(src)
    if (match) return { type: name, raw: match[0], formula: match[1] }
  }
  return { name, level, start, tokenize }
}

function typeset(el: HTMLElement, raw: string, display: boolean) {
  const width = raw.startsWith('$') && !display ? 1 : 2
  el.className = display ? 'formula display-formula' : 'formula'
  el.title = raw
  el.setAttribute('aria-label', raw)
  try {
    katex.render(raw.slice(width, -width), el, {
      displayMode: display,
      output: 'html',
      trust: false,
      strict: 'ignore',
      maxExpand: 500,
      maxSize: 20,
    })
  } catch {
    el.textContent = raw
  }
}

export function formulaNode(display: boolean) {
  const tokenizer = syntax(display)
  const tag = display ? 'div' : 'span'
  return Node.create({
    name: tokenizer.name,
    group: display ? 'block' : 'inline',
    inline: !display,
    atom: true,
    addAttributes: () => ({ raw: { default: '' } }),
    markdownTokenizer: {
      ...tokenizer,
      tokenize(src) {
        // Preserve an explicitly escaped dollar through a rich-text save.
        if (!display && src.startsWith('\\$')) return { type: tokenizer.name, raw: '\\$', formula: '\\$' }
        return tokenizer.tokenize(src)
      },
    },
    parseMarkdown: (t, h) => h.createNode(tokenizer.name, { raw: t.formula }),
    renderMarkdown: (node) => node.attrs?.raw ?? '',
    renderText: ({ node }) => node.attrs.raw,
    parseHTML: () => [
      { tag: tag + '[data-formula]', getAttrs: (el) => ({ raw: el.getAttribute('data-formula') }) },
    ],
    renderHTML: ({ node }) => [tag, { 'data-formula': node.attrs.raw }, node.attrs.raw],
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement(tag)
        if (node.attrs.raw === '\\$') dom.textContent = '$'
        else typeset(dom, node.attrs.raw, display)
        return { dom }
      }
    },
    addInputRules() {
      const type = this.type
      const pattern = display
        ? /^(\$\$[^\n]+?\$\$|\\\[[^\n]+?\\\])$/
        : /(?<![\\$])(\$(?!\$|\s)(?:\\[^\n]|[^\\$\n])+?(?<!\s)\$|\\\([^\n]+?\\\))$/
      return [
        new InputRule({
          find: pattern,
          handler({ state, range, match }) {
            const pos = state.doc.resolve(range.from)
            if (pos.parent.type.spec.code || pos.marks().some((m) => m.type.spec.code)) return null
            const node = type.create({ raw: match[1] })
            if (display) {
              if (pos.parent.type.name !== 'paragraph' || pos.parentOffset || pos.end() !== range.to)
                return null
              const index = pos.index(-1)
              if (!pos.node(-1).canReplaceWith(index, index + 1, type)) return null
              state.tr.replaceWith(pos.before(), pos.after(), node)
            } else state.tr.replaceWith(range.from, range.to, node)
          },
        }),
      ]
    },
  })
}

// Parse into inert slots first. Only insert KaTeX's DOM after sanitizing the
// surrounding Markdown, without allowing arbitrary styles or SVG in notes.
export function previewMath() {
  const slots: { raw: string; display: boolean }[] = []
  const prefix = 'znote-formula-' + crypto.randomUUID() + '-'
  const parser = new Marked({
    extensions: [true, false].map((display) => {
      const { name, level, start, tokenize } = syntax(display)
      return {
        name,
        level,
        start,
        tokenizer: tokenize,
        renderer(token) {
          const index = slots.push({ raw: token.formula, display }) - 1
          const tag = display ? 'div' : 'span'
          return '<' + tag + ' title="' + prefix + index + '"></' + tag + '>'
        },
      }
    }),
  })
  return {
    parser,
    fill(fragment: DocumentFragment) {
      if (!slots.length) return
      for (const el of fragment.querySelectorAll<HTMLElement>('[title^="' + prefix + '"]')) {
        const slot = slots[Number(el.title.slice(prefix.length))]
        if (slot) typeset(el, slot.raw, slot.display)
      }
    },
  }
}
