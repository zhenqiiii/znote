import { Markdown, MarkdownManager } from '@tiptap/markdown'
import { Lexer } from 'marked'

// WebKit can repeatedly copy the remaining string as marked consumes blocks.
// Bound that work at blank lines before unindented prose or a heading. Keep a
// single token list and resolve inline markup only after the last block.
export class NoteLexer<Output = string, Render = string> extends Lexer<Output, Render> {
  override lex(source: string) {
    // Fenced code, HTML and link definitions can span apparent paragraph breaks.
    if (source.length < 4096 || /\r|<|`{3}|~{3}|\]:/.test(source)) return super.lex(source)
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
