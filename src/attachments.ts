import { asDataURL, base, isImage, join, parent, type Folder } from './files'

export type AttachmentLocation = { anchor: 'note' | 'workspace'; path: string }
export const defaultLocation: AttachmentLocation = { anchor: 'note', path: 'assets' }

// Paths are relative to the chosen directory on both platforms.
export function folderPath(input: string) {
  const path = input.trim().replaceAll('\\', '/').replace(/\/+$/, '')
  if (!path && input.trim()) throw new Error('请填写空间内的相对路径。')
  if (!path) return ''
  for (const part of path.split('/')) {
    if (!part || part === '.' || part === '..' || /[:*?"<>|\u0000-\u001f]/.test(part) || /[. ]$/.test(part))
      throw new Error('请填写相对路径，例如「资料/图片」。')
  }
  return path
}

export function attachmentDirectory(note: string, location: AttachmentLocation) {
  const root = location.anchor === 'note' ? parent(note) : ''
  const path = folderPath(location.path)
  return path ? join(root, path) : root
}

export function imageLink(note: string, target: string) {
  const source = parent(note).split('/').filter(Boolean)
  const parts = target.split('/')
  let shared = 0
  while (shared < source.length && source[shared] === parts[shared]) shared++
  const relative = '../'.repeat(source.length - shared) + parts.slice(shared).join('/')
  return relative.replace(/[()\s#?%<>\\\[\]":]/g, (c) =>
    c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c),
  )
}

export async function imageFolder(
  folder: Folder,
  note: string,
  location: AttachmentLocation,
  planOnly = false,
) {
  let dir = location.anchor === 'note' ? parent(note) : ''
  let entries = await folder.list(dir, true)
  for (const part of folderPath(location.path).split('/').filter(Boolean)) {
    const existing =
      entries.find((e) => base(e.path) === part) ??
      entries.find((e) => base(e.path).toLowerCase() === part.toLowerCase())
    if (existing && !existing.dir) throw new Error('「' + part + '」不是文件夹，请调整附件存放位置。')
    dir = existing?.path ?? join(dir, part)
    if (!existing && planOnly) {
      entries = []
      continue
    }
    if (!existing) await folder.create(dir, { dir: true })
    entries = await folder.list(dir, true)
  }
  return { dir, entries }
}

export function imageNames(existing: string[]) {
  const key = (name: string) => name.normalize().toLowerCase()
  const taken = new Set(existing.map(key))
  return (original: string) => {
    let name = original
    const dot = name.lastIndexOf('.')
    for (let n = 1; taken.has(key(name)); n++) {
      name = original.slice(0, dot) + '-' + n + original.slice(dot)
    }
    taken.add(key(name))
    return name
  }
}

export async function storeImage(folder: Folder, note: string, location: AttachmentLocation, file: File) {
  if (!isImage(file.name) || /[\\/]/.test(file.name) || file.size > 24 * 1024 * 1024)
    throw new Error('请选择 24 MB 以内的 PNG、JPEG、GIF、BMP、WebP 或 AVIF 图片。')
  const image = (await asDataURL(file)).split(',')[1]
  const { dir, entries } = await imageFolder(folder, note, location)
  const name = imageNames(entries.map((e) => base(e.path)))(file.name)
  const target = join(dir, name)
  const src = imageLink(note, target)
  await folder.create(target, { image })
  return { src, alt: name.replace(/[\[\]\\]/g, '') }
}
