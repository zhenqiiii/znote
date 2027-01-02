import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, ArrowDown, CaseSensitive, ChevronRight, X } from 'lucide-react'
import { EditorView } from '@codemirror/view'
import type { Editor } from '@tiptap/core'
import { literal, richHits, sourceHits, type FindRequest, type Hit } from './search'
import { Tool } from './ui'
import { restoreRichFocus } from './reading'
import type { LocalDoc } from './document'

type Views = { area: HTMLElement; rich?: Editor; source?: EditorView }

function matches({ area, rich, source }: Views, query: string, sensitive: boolean) {
  const hits: Hit[] = []
  const ranges: Range[] = []
  if (!query) return { hits, ranges }
  const re = literal(query, sensitive)
  function scan(text: string, offset: number) {
    for (const m of text.matchAll(re)) {
      const from = offset + m.index!
      hits.push({ from, to: from + m[0].length })
    }
  }
  if (source) scan(source.state.doc.toString(), 0)
  else if (rich) {
    rich.state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return
      // Inline marks can split one word into several nodes. A leaf occupies one position.
      scan(node.textBetween(0, node.content.size, '', '\u0000'), pos + 1)
      return false
    })
  } else {
    const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT)
    let text = '',
      block: Element | null = null
    const nodes: { node: Node; start: number }[] = []
    function finish() {
      let index = 0
      for (const m of text.matchAll(re)) {
        const from = m.index!,
          to = from + m[0].length
        while (nodes[index + 1]?.start <= from) index++
        const range = document.createRange()
        range.setStart(nodes[index].node, from - nodes[index].start)
        while (nodes[index + 1]?.start < to) index++
        range.setEnd(nodes[index].node, to - nodes[index].start)
        hits.push({ from, to })
        ranges.push(range)
      }
      text = ''
      nodes.length = 0
    }
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement?.closest('p,li,h1,h2,h3,h4,h5,h6,pre,td,th,div,summary') ?? null
      if (block !== parent) {
        finish()
        block = parent
      }
      nodes.push({ node, start: text.length })
      text += node.textContent
    }
    finish()
  }
  return { hits, ranges }
}

export function FindBar({
  doc,
  views,
  request,
  close,
}: {
  doc: LocalDoc
  views: Views
  request: FindRequest
  close: () => void
}) {
  const { rich, source, area } = views
  const [query, setQuery] = useState(request.query ?? '')
  const [sensitive, toggleCase] = useState(false)
  const [replacement, setReplacement] = useState('')
  const [expand, setExpand] = useState(false)
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const { hits, ranges } = useMemo(
    () => matches(views, query, sensitive),
    [area, rich, source, query, sensitive, doc.revision],
  )
  const current = hits.length ? index % hits.length : 0
  const step = (delta: number) => setIndex((current + hits.length + delta) % hits.length)
  const preview = !rich && !source
  useLayoutEffect(() => {
    if (request.query) {
      setQuery(request.query)
      toggleCase(false)
      setIndex(
        request.offset == null
          ? 0
          : [...doc.text.slice(0, request.offset).matchAll(literal(request.query))].length,
      )
    }
    input.current?.select()
  }, [request])
  useLayoutEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('dialog[open]')) return
      e.preventDefault()
      close()
      restoreRichFocus(rich)
      source?.focus()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [close, rich, source])
  useLayoutEffect(() => {
    const hit = hits[current]
    const marks = { hits, current }
    if (source) {
      source.dispatch({
        effects: [
          sourceHits.of(marks),
          ...(hit ? [EditorView.scrollIntoView(hit.from, { y: 'center' })] : []),
        ],
      })
    } else if (rich) {
      rich.view.dispatch(rich.state.tr.setMeta(richHits, marks))
      area.querySelector('.current-hit')?.scrollIntoView({ block: 'center' })
    } else {
      const all = new Highlight(),
        active = new Highlight()
      for (const [i, range] of ranges.entries()) (i === current ? active : all).add(range)
      CSS.highlights.set('found', all)
      CSS.highlights.set('current-hit', active)
      if (hit) {
        const range = ranges[current]
        const code = range.startContainer.parentElement?.closest('.diagram pre')
        code?.classList.add('diagram-match')
        let details = range.startContainer.parentElement?.closest('details')
        while (details) {
          details.open = true
          details = details.parentElement?.closest('details')
        }
        area.scrollTop +=
          range.getBoundingClientRect().top - area.getBoundingClientRect().top - area.clientHeight / 2
        return () => code?.classList.remove('diagram-match')
      }
    }
  }, [rich, source, hits, ranges, current, area])
  useLayoutEffect(
    () => () => {
      const clear = { hits: [], current: 0 }
      if (rich && !rich.isDestroyed) rich.view.dispatch(rich.state.tr.setMeta(richHits, clear))
      if (source) source.dispatch({ effects: sourceHits.of(clear) })
      CSS.highlights?.delete('found')
      CSS.highlights?.delete('current-hit')
    },
    [rich, source],
  )

  function replace(all: boolean) {
    if (!hits.length || preview) return
    const selected = all ? hits : [hits[current]]
    if (source)
      source.dispatch({
        changes: selected.map(({ from, to }) => ({ from, to, insert: replacement })),
        userEvent: 'input.replace',
      })
    if (rich) {
      const tr = rich.state.tr
      for (const { from, to } of [...selected].reverse()) tr.insertText(replacement, from, to)
      rich.view.dispatch(tr)
    }
    const count = replacement.match(literal(query, sensitive))?.length ?? 0
    setIndex(all ? 0 : current + count)
  }
  return (
    <div className="find" role="search" aria-label="文内查找">
      <div>
        {!preview && (
          <Tool icon={ChevronRight} label="显示替换" on={expand} onClick={() => setExpand(!expand)} />
        )}
        <input
          ref={input}
          aria-label="查找"
          placeholder="查找"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && hits.length) step(e.shiftKey ? -1 : 1)
          }}
        />
        <small aria-live="polite">
          {hits.length ? current + 1 : 0} / {hits.length}
        </small>
        <Tool
          label="区分大小写"
          icon={CaseSensitive}
          on={sensitive}
          onClick={() => {
            toggleCase(!sensitive)
            setIndex(0)
          }}
        />
        <Tool label="上一个" icon={ArrowUp} disabled={!hits.length} onClick={() => step(-1)} />
        <Tool label="下一个" icon={ArrowDown} disabled={!hits.length} onClick={() => step(1)} />
        <Tool label="关闭查找" icon={X} onClick={close} />
      </div>
      {!preview && expand && (
        <div>
          <input
            aria-label="替换为"
            placeholder="替换为"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) replace(false)
            }}
          />
          <button disabled={!hits.length} onClick={() => replace(false)}>
            替换
          </button>
          <button disabled={!hits.length} onClick={() => replace(true)}>
            全部替换
          </button>
        </div>
      )}
    </div>
  )
}
