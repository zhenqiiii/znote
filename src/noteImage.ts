import Image from '@tiptap/extension-image'
import type { LocalDoc } from './document'
import { localPath, relativePath, resolveImage, type FileData, type Folder } from './files'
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

type Picture = Extract<FileData, { kind: 'image' }>
const linked = new WeakMap<HTMLImageElement, { src: string; data: Picture; doc: LocalDoc }>()

export type ImageTarget = { path: string; note: string; folder: Folder; data: Picture }

export function imageTarget(el: HTMLImageElement, doc: LocalDoc): ImageTarget | undefined {
  const { folder, path: note, data } = doc
  if (data.kind === 'image') return { folder, note, path: note, data }
  const link = linked.get(el)
  const path = link && relativePath(note, link.src)
  if (link && path && link.doc === doc) return { folder, note, path, data: link.data }
}

export function refreshImages(target: ImageTarget, data: Picture) {
  const { folder } = target
  const key = (path: string) => {
    const p = localPath(folder, path)
    return folder.insensitive ? p.normalize().toLowerCase() : p
  }
  for (const el of document.querySelectorAll<HTMLImageElement>('.area img')) {
    const link = linked.get(el)
    if (!link || link.doc.folder !== folder) continue
    const path = relativePath(link.doc.path, link.src)
    if (path && key(path) === key(target.path)) {
      link.data = data
      el.src = data.content
    }
  }
}

function showImage(el: HTMLImageElement, src: string, doc: LocalDoc, data: Picture) {
  linked.set(el, { src, data, doc })
  el.src = data.content
  el.classList.remove('missing')
}

export function fillImage(el: HTMLImageElement, src: string, doc: LocalDoc) {
  el.alt ||= src
  el.removeAttribute('src')
  el.classList.add('missing')
  el.title ||= src
  return resolveImage(doc.folder, doc.path, src)
    .then((data) => {
      if (data) {
        showImage(el, src, doc, data)
        return el.decode()
      }
    })
    .catch(() => {})
}

// A clone can contain thousands of images. Only reload those actually on screen.
export function refreshLinkedImages(folder: Folder, changed: Set<string>) {
  for (const img of document.querySelectorAll<HTMLImageElement>('.area img')) {
    const link = linked.get(img)
    if (!link || link.doc.folder !== folder) continue
    const path = relativePath(link.doc.path, link.src)
    if (path && changed.has(localPath(folder, path))) void fillImage(img, link.src, link.doc)
  }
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
      // Moving a block can rebuild adjacent views too. Reuse only images still
      // mounted in this editor, including ones replaced in the same update.
      const mounted = new Map<string, Set<HTMLImageElement>>()
      return (props) => {
        const image = document.createElement('img')
        const { src, alt, title } = props.node.attrs
        image.alt = alt || src || ''
        image.title = title || src || ''
        const copies = mounted.get(src) ?? new Set<HTMLImageElement>()
        const previous = copies.values().next().value
        const data = previous?.hasAttribute('src') && linked.get(previous)?.data
        if (data) showImage(image, src, doc, data)
        else void fillImage(image, src || '', doc)
        copies.add(image)
        mounted.set(src, copies)
        const view = resizableImage(image, props)
        return {
          ...view,
          destroy() {
            view.destroy?.()
            queueMicrotask(() => {
              copies.delete(image)
              if (!copies.size) mounted.delete(src)
            })
          },
        }
      }
    },
  })
}
