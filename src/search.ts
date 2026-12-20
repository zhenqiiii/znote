import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration as Mark, DecorationSet } from '@tiptap/pm/view'
import { StateEffect, StateField } from '@codemirror/state'
import { EditorView, Decoration } from '@codemirror/view'

export type Hit = { from: number; to: number }
export type FindRequest = { query?: string; offset?: number }
type Highlights = { hits: Hit[]; current: number }
const style = (i: number, current: number) => (i === current ? 'found current-hit' : 'found')

export function literal(query: string, sensitive = false) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), sensitive ? 'gu' : 'giu')
}

export const richHits = new PluginKey<DecorationSet>('find')
export const richSearch = Extension.create({
  name: 'noteSearch',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: richHits,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, previous) {
            const marks: Highlights | undefined = tr.getMeta(richHits)
            if (!marks) return tr.docChanged ? DecorationSet.empty : previous
            return DecorationSet.create(
              tr.doc,
              marks.hits.map(({ from, to }, i) => Mark.inline(from, to, { class: style(i, marks.current) })),
            )
          },
        },
        props: { decorations: (state) => richHits.getState(state) },
      }),
    ]
  },
})

export const sourceHits = StateEffect.define<Highlights>()
export const sourceSearch = StateField.define({
  create: () => Decoration.none,
  update(set, tr) {
    for (const effect of tr.effects)
      if (effect.is(sourceHits)) {
        const { hits, current } = effect.value
        return Decoration.set(
          hits.map(({ from, to }, i) => Decoration.mark({ class: style(i, current) }).range(from, to)),
        )
      }
    return tr.docChanged ? Decoration.none : set
  },
  provide: (field) => EditorView.decorations.from(field),
})
