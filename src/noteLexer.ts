import { Markdown, MarkdownManager } from '@tiptap/markdown'
import { Lexer, Tokenizer, type MarkedOptions } from 'marked'

// Older versions saved e.g. 前**<span ...>重点</span>**后. Marked treats
// the HTML boundaries as punctuation, so stars next to Chinese words become
// literal. Adjust only its delimiter scan, never the source or token offsets.
class NoteTokenizer<Output, Render> extends Tokenizer<Output, Render> {
  override emStrong(src: string, masked: string, previous?: string) {
    if (src[0] === '*') {
      if (/^\*{1,3}<(?:span|mark|u|sup|sub)\b/i.test(src)) previous = ''
      if (src.includes('</')) {
        masked = masked
          .slice(-src.length)
          .replace(/\](?=\*)/g, (end, index: number) =>
            /<\/(?:span|mark|u|sup|sub)>$/i.test(src.slice(Math.max(0, index - 7), index + 1)) ? 'a' : end,
          )
      }
    }
    return super.emStrong(src, masked, previous)
  }
}

// WebKit can repeatedly copy the remaining string as marked consumes blocks.
// Bound that work at blank lines before unindented prose or a heading. Keep a
// single token list and resolve inline markup only after the last block.
export class NoteLexer<Output = string, Render = string> extends Lexer<Output, Render> {
  constructor(options?: MarkedOptions<Output, Render>) {
    super({ gfm: true, ...options, tokenizer: new NoteTokenizer<Output, Render>() })
  }
  override lex(source: string) {
    // Fenced code, display math, HTML and link definitions can span apparent paragraph breaks.
    if (source.length < 4096 || /\r|<|`{3}|~{3}|\]:|\$\$|\\\[/.test(source)) return super.lex(source)
    let start = 0
    for (const gap of source.matchAll(/\n\n(?=[\p{L}#])/gu)) {
      const end = gap.index + 2
      if (end - start < 2048) continue
      this.blockTokens(source.slice(start, end), this.tokens)
      start = end
    }
    return super.lex(source.slice(start))
  }
}

export function noteMarkdown() {
  // Use a fresh parser per editor so its inline extensions stay local to that tab.
  const marked = new MarkdownManager({ extensions: [] }).instance
  marked.Lexer = NoteLexer
  return Markdown.configure({ marked })
}
