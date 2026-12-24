import { base, errorText, isImage, isNote, join, parent, type Folder } from './files'
import { destinations, linkTarget } from './links'
import { imageFolder, imageLink, imageNames, type AttachmentLocation } from './attachments'
import type { LocalDoc } from './document'

// Keep the exact Markdown between image paths. Only the source window may
// choose files to read. The destination chooses names within its own space.
export type CopiedNote = {
  id: string
  name: string
  images: string[]
  parts: string[]
  order: number[]
}

export type NotePlan = { id: string; directory: string; names: string[]; text: string }

const pathKey = (path: string, insensitive?: boolean) => (insensitive ? path.normalize().toLowerCase() : path)

export function imageTemplate(text: string, path: string, insensitive = false): CopiedNote | undefined {
  if (!text.includes('![') && !/<img\s/i.test(text)) return
  const images: string[] = []
  const indices = new Map<string, number>()
  const parts: string[] = []
  const order: number[] = []
  let last = 0
  for (const { image, raw, start } of destinations(text)) {
    if (!image) continue
    const target = linkTarget(path, raw)
    if (!target || !isImage(target)) continue
    const key = pathKey(target, insensitive)
    let index = indices.get(key)
    if (index === undefined) {
      index = images.push(target) - 1
      indices.set(key, index)
    }
    parts.push(text.slice(last, start))
    order.push(index)
    last = start + raw.split(/[?#]/, 1)[0].length
  }
  if (!order.length) return
  parts.push(text.slice(last))
  return { id: crypto.randomUUID(), name: base(path), images, parts, order }
}

export async function copySource(folder: Folder, path: string, doc?: LocalDoc) {
  if (!isNote(path)) return { version: doc?.savedVersion }
  const data = doc?.savedVersion
    ? {
        kind: 'text' as const,
        content:
          doc.data.kind === 'text' && doc.data.version === doc.savedVersion
            ? doc.data.content
            : doc.raw(doc.saved),
        version: doc.savedVersion,
      }
    : await folder.read(path)
  if (data.kind !== 'text') return {}
  return { version: data.version, note: imageTemplate(data.content, path, folder.insensitive) }
}

export async function planNote(
  folder: Folder,
  dir: string,
  location: AttachmentLocation,
  note: CopiedNote,
): Promise<NotePlan> {
  const path = join(dir, note.name)
  const target = await imageFolder(folder, path, location, true)
  const reserve = imageNames(target.entries.map((e) => base(e.path)))
  const names = note.images.map((source) => reserve(base(source)))
  const links = names.map((name) =>
    imageLink(path, join(target.dir, name)).replaceAll("'", '%27').replaceAll('&', '%26'),
  )
  let text = note.parts[0]
  note.order.forEach((index, i) => {
    text += links[index] + note.parts[i + 1]
  })
  return { id: note.id, directory: target.dir, names, text }
}

// Moves reuse an image already in the destination directory. Unlike copying,
// moving must also update links in other notes, only after confirmation.
export async function planImageMoves(
  folder: Folder,
  dest: string,
  location: AttachmentLocation,
  note: CopiedNote,
) {
  const { dir, entries } = await imageFolder(folder, dest, location, true)
  const reserve = imageNames(entries.map((e) => base(e.path)))
  const key = (path: string) => pathKey(path, folder.insensitive)
  const moves = note.images
    .filter((source) => key(parent(source)) !== key(dir))
    .map((source) => ({ source, target: join(dir, reserve(base(source))) }))
  const paths = new Map(moves.map(({ source, target }) => [key(source), target]))
  const moved: typeof moves = []
  const undo = async () => {
    const failed: string[] = []
    for (const image of moved.reverse()) {
      try {
        await folder.manage!('move', { path: image.target, dir: false }, image.source)
      } catch {
        failed.push(image.target)
      }
    }
    if (failed.length) throw Error('请检查图片「' + failed.join('、') + '」。')
  }
  return {
    lookup: (path: string) => paths.get(key(path)),
    undo,
    async move() {
      if (!moves.length) return
      await imageFolder(folder, dest, location)
      try {
        for (const image of moves) {
          await folder.manage!('move', { path: image.source, dir: false }, image.target)
          moved.push(image)
        }
      } catch (e) {
        await undo()
        throw Error('无法移动图片「' + moves[moved.length].source + '」。' + errorText(e))
      }
    },
  }
}
