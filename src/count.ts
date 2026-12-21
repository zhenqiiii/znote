import type { Text } from '@codemirror/state'
import { getText, getTextSerializersFromSchema, type Editor } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'

export function count(text: string) {
  return (
    text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{Script=Latin}\p{N}]+/gu) || []
  ).length
}

// ProseMirror reuses unchanged blocks. Words never span two top-level blocks.
const blockCounts = new WeakMap<Node, number>()
export function richCount(editor: Editor) {
  const { doc, schema } = editor.state
  const textSerializers = getTextSerializersFromSchema(schema)
  let total = 0
  doc.forEach((block) => {
    let words = blockCounts.get(block)
    if (words === undefined) {
      words = count(getText(doc.type.create(null, block), { textSerializers }))
      blockCounts.set(block, words)
    }
    total += words
  })
  return total
}

// CodeMirror's immutable text tree splits only between lines. Edits replace
// the affected branches, so unchanged portions retain their exact word count.
const sourceCounts = new WeakMap<Text, number>()
export function sourceCount(text: Text): number {
  const cached = sourceCounts.get(text)
  if (cached !== undefined) return cached
  const words = text.children
    ? text.children.reduce((sum, part) => sum + sourceCount(part), 0)
    : count(text.toString())
  sourceCounts.set(text, words)
  return words
}
