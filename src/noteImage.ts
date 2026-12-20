import Image from '@tiptap/extension-image'
import type { LocalDoc } from './document'
import { resolveImage } from './files'
import { resizableImage } from './imageResize'

// Only standalone images with attributes we can round-trip belong in the rich editor.
// Other HTML (including inline images, captions and styles) stays in preview/source.
export function isSizedImage(tag: string) {
  if (!/^<img\s/i.test(tag)) return false
  const attrs = new Map<string, string>()
  let rest = tag.slice(4)
  const attribute = /^[ \t]+(src|alt|title|width)\s*=\s*(?:"([^"<>\n]*)"|'([^'<>\n]*)')/i
  for (let match; (match = attribute.exec(rest));) {
    const name = match[1].toLowerCase()
    if (attrs.has(name)) return false
    attrs.set(name, match[2] ?? match[3])
    rest = rest.slice(match[0].length)
  }
  const src = attrs.get('src')
  return (
    /^\s*\/?>$/.test(rest) &&
    !!src &&
    !/^(?:[a-z][\w+.-]*:|\/|#)/i.test(src) &&
    /^[1-9]\d{0,4}$/.test(attrs.get('width') ?? '')
  )
}

function attribute(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\n', '&#10;')
}

export function fillImage(el: HTMLImageElement, src: string, doc: LocalDoc) {
  el.alt ||= src
  el.removeAttribute('src')
  el.classList.add('missing')
  el.title ||= src
  return resolveImage(doc.folder, doc.path, src)
    .then((uri) => {
      if (uri) {
        el.src = uri
        el.classList.remove('missing')
        return el.decode()
      }
    })
    .catch(() => {})
}

export function noteImage(doc: LocalDoc) {
  return Image.extend({
    renderMarkdown(node, helpers, context) {
      const { src, alt, title, width } = node.attrs ?? {}
      if (!width) return this.parent!(node, helpers, context)
      const caption = title ? ' title="' + attribute(title) + '"' : ''
      return (
        '<img src="' +
        attribute(src) +
        '" alt="' +
        attribute(alt ?? '') +
        '"' +
        caption +
        ' width="' +
        Number(width) +
        '">'
      )
    },
    addNodeView() {
      return (props) => {
        const image = document.createElement('img')
        const { src, alt, title } = props.node.attrs
        image.alt = alt || ''
        image.title = title || ''
        fillImage(image, src || '', doc)
        return resizableImage(image, props)
      }
    },
  })
}
