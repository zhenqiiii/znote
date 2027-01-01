import { native as host } from './platform'
import type { WorkspaceState } from './preferences'
import type { CopiedNote, NotePlan } from './copyNote'
export type Entry = { path: string; dir: boolean; link?: boolean; modified?: number; created?: number }
export type DragPoint = { x: number; y: number }
export type FileAction = 'trash' | 'move' | 'duplicate' | 'copyPath' | 'copyFile'
export type FileData =
  | { kind: 'text'; content: string; version: string; size: number }
  | { kind: 'image'; content: string; size: number; version: string }
  | { kind: 'other'; size: number }
export type Folder = {
  name: string
  id: string
  sample: boolean
  blank?: boolean
  token?: string
  opened?: string[]
  watching?: boolean
  insensitive?: boolean
  state?: WorkspaceState
  workspaces?: string[]
  reopen?(path: string): Promise<Folder | null>
  newWindow?(path: string): Promise<void>
  canPaste?(): Promise<boolean>
  paste?(
    dir: string,
    ticket?: string,
    plan?: NotePlan | 'noteOnly' | 'cancel',
  ): Promise<string | CopiedNote | null>
  dragFile?(
    phase: 'over' | 'leave' | 'drop',
    path: string,
    point?: DragPoint,
    version?: string,
    note?: CopiedNote,
  ): Promise<void>
  forget?(path: string): Promise<string[]>
  list(path: string, hidden: boolean, withDates?: boolean): Promise<Entry[]>
  read(path: string): Promise<FileData>
  write(path: string, text: string, version: string): Promise<string>
  writeImage(path: string, blob: Blob, version: string, note: string): Promise<string>
  create(path: string, data: { dir?: boolean; text?: string; image?: string }): Promise<void>
  rename?(path: string, name: string, version?: string): Promise<void>
  manage?(
    action: FileAction,
    item: Entry,
    destination?: string,
    version?: string,
    note?: CopiedNote,
    plan?: NotePlan,
  ): Promise<void>
  reveal?(path: string): Promise<void>
}
type NativeFolder = {
  name: string
  id: string
  sample: boolean
  blank?: boolean
  token: string
  workspaces: string[]
  state?: WorkspaceState
}
type Directory = FileSystemDirectoryHandle
declare global {
  interface Window {
    webkit?: { messageHandlers?: { znote?: { postMessage(body: unknown): Promise<unknown> } } }
    showDirectoryPicker?: (args: { mode: 'readwrite' }) => Promise<Directory>
    znoteCommand?: (key: string) => void
    znoteClose?: () => Promise<boolean>
  }
}

export const external = (path: string) => /^(?:[a-z]:)?\//i.test(path)
export function localPath(folder: Folder, path: string) {
  if (folder.blank) return path
  const root = folder.id.replaceAll('\\', '/').replace(/\/$/, '') + '/'
  return (folder.insensitive ? path.toLowerCase().startsWith(root.toLowerCase()) : path.startsWith(root))
    ? path.slice(root.length)
    : path
}
export const base = (path: string) => path.split('/').pop() || ''
export const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const join = (dir: string, name: string) => (dir ? dir + '/' + name : name)
export const ext = (path: string) => base(path).split('.').pop()?.toLowerCase() ?? ''
export const isNote = (path: string) => /\.(md|markdown|mdown)$/i.test(path)
export const isHtml = (path: string) => /\.html?$/i.test(path)
export const isImage = (path: string) => /\.(jpe?g|gif|png|bmp|webp|avif)$/i.test(path)
export const example = '旅行手记/京都散步计划.md'
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const containsPath = (dir: string, path: string) => path === dir || path.startsWith(dir + '/')

export const untitled = '未命名'
export const noteTitle = (path: string) => base(path).replace(/\.[^.]+$/, '')

export function validateName(name: string) {
  if (!name || /[\\/:*?"<>|\u0000-\u001f]/.test(name) || /[. ]$/.test(name))
    throw new Error('请输入有效名称，不能包含斜杠、冒号或特殊符号。')
  if (/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name))
    throw new Error('这是 Windows 保留名称，请换一个名称。')
}

// Only the filename supplies the title. Keep the original extension, including its case.
export async function notePath(folder: Folder, dir: string, title = untitled, current?: string) {
  const stem = title.trim() || untitled
  validateName(stem)
  const suffix = current ? current.slice(current.lastIndexOf('.')) : '.md'
  let name = stem + suffix
  // A standalone note grants access to that file only, not the rest of its directory.
  if (current && external(current)) return current.slice(0, current.lastIndexOf('/') + 1) + name
  const taken = new Set(
    (await folder.list(dir, true))
      .filter((e) => e.path !== current)
      .map((e) => base(e.path).normalize().toLowerCase()),
  )
  for (let n = 2; taken.has(name.normalize().toLowerCase()); n++) name = stem + ' ' + n + suffix
  return join(dir, name)
}

export async function duplicatePath(folder: Folder, path: string) {
  const dir = parent(path)
  const taken = new Set((await folder.list(dir, true)).map((e) => base(e.path).toLowerCase()))
  const name = base(path)
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const suffix = dot > 0 ? name.slice(dot) : ''
  let candidate = stem + ' 副本' + suffix
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = stem + ' 副本 ' + n + suffix
  return join(dir, candidate)
}

export function relativePath(note: string, href: string) {
  if (!href || /^(?:[a-z][\w+.-]*:|\/|#)/i.test(href)) return
  const parts = parent(note).split('/').filter(Boolean)
  try {
    for (const part of decodeURIComponent(href.split(/[?#]/)[0]).split('/')) {
      if (!part || part === '.') continue
      if (part === '..') {
        if (!parts.pop()) return
      } else parts.push(part)
    }
    return (note.startsWith('//') ? '//' : note.startsWith('/') ? '/' : '') + parts.join('/')
  } catch {
    return
  }
}

export async function resolveImage(folder: Folder, note: string, src: string) {
  const path = relativePath(note, src)
  if (!path || !isImage(path)) return
  return readImage(folder, note, path)
}

// For standalone HTML the host resolves assets relative to the opened file's folder.
export async function readHtmlAsset(folder: Folder, page: string, path: string) {
  if (!external(page)) return folder.read(path)
  if (host)
    return (await host.postMessage({
      action: 'readHtmlAsset',
      token: folder.token,
      path: page,
      name: path,
    })) as FileData
}

export async function readImage(folder: Folder, note: string, path: string) {
  const data =
    external(note) && host
      ? ((await host.postMessage({
          action: 'readImage',
          token: folder.token,
          path: note,
          name: path,
        })) as FileData)
      : await folder.read(path)
  if (data.kind === 'image') return data
}

export function asDataURL(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

function nativeFolder(root: NativeFolder): Folder {
  const send = async <T>(action: string, path: string, args = {}) => {
    const value = (await host!.postMessage({ action, path, token: root.token, ...args })) as T
    if (
      !external(path) &&
      (action !== 'pasteFile' || typeof value === 'string') &&
      ['write', 'writeImage', 'create', 'rename', 'move', 'trash', 'duplicate', 'pasteFile'].includes(action)
    )
      window.dispatchEvent(new Event('znote:edited'))
    return value
  }
  return {
    ...root,
    reopen: async (path) => {
      const result = await send<NativeFolder | null>('workspace', path)
      return result ? nativeFolder(result) : null
    },
    newWindow: (path) => send('newWindow', path),
    canPaste: () => send('canPaste', ''),
    paste: (dir, ticket, plan) =>
      send('pasteFile', dir, {
        ...(ticket && { name: ticket }),
        ...(typeof plan === 'string' ? { choice: plan } : plan && { plan }),
      }),
    dragFile: (name, path, point, version, note) =>
      send('fileDrag', path, { name, ...point, ...(version && { version }), ...(note && { note }) }),
    forget: (path) => send('forget', path),
    list: (path, hidden) => send('list', path, { hidden }),
    read: (path) => send('read', path),
    write: (path, text, version) => send('write', path, { text, version }),
    async writeImage(path, blob, version, note) {
      const image = (await asDataURL(blob)).split(',')[1]
      return external(note)
        ? send('writeImage', note, { name: path, image, version })
        : send('writeImage', path, { image, version })
    },
    create: (path, data) => send('create', path, data),
    rename: (path, name, version) => send('rename', path, { name, ...(version && { version }) }),
    manage: (action, item, destination, version, note, plan) =>
      send(action, item.path, {
        dir: item.dir,
        ...(destination && { destination }),
        ...(version && { version }),
        ...(note && { note }),
        ...(plan && { plan }),
      }),
    reveal: (path) => send('reveal', path),
  }
}

export async function openClone(token: string, path: string, sync: object): Promise<Folder | null> {
  const root = (await host!.postMessage({ action: 'clone', token, path, sync })) as NativeFolder | null
  return root ? nativeFolder(root) : null
}

export async function openFolder(action: 'start' | 'pick' | 'sample'): Promise<Folder | null> {
  if (host) {
    const root = (await host.postMessage({ action })) as NativeFolder | null
    return root ? nativeFolder(root) : null
  }
  if (action === 'pick') {
    if (!window.showDirectoryPicker) throw new Error('在桌面版 Znote 或电脑版 Chrome 中打开本地文件夹。')
    try {
      return browserFolder(await window.showDirectoryPicker({ mode: 'readwrite' }), false)
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return null
      throw e
    }
  }
  const storage = await navigator.storage.getDirectory()
  const dir = await storage.getDirectoryHandle('我的笔记', { create: true })
  if (!(await storage.getFileHandle('initialized').catch(() => null))) {
    const paths: string[] = await (await fetch('samples.json')).json()
    await Promise.all(
      paths.map(async (path) => {
        let current = dir
        for (const name of parent(path).split('/').filter(Boolean)) {
          current = await current.getDirectoryHandle(name, { create: true })
        }
        if (await current.getFileHandle(base(path)).catch(() => null)) return
        const response = await fetch('samples/' + path)
        if (!response.ok) throw new Error('无法读取示例。')
        const file = await current.getFileHandle(base(path), { create: true })
        await writeBlob(file, await response.blob())
      }),
    )
    await storage.getFileHandle('initialized', { create: true })
  }
  return browserFolder(dir as Directory, true)
}

async function writeBlob(file: FileSystemFileHandle, data: Blob | string) {
  const stream = await file.createWritable()
  await stream.write(data)
  await stream.close()
}

function browserFolder(root: Directory, sample: boolean): Folder {
  async function directory(path: string) {
    let dir = root
    for (const name of path.split('/').filter(Boolean))
      dir = (await dir.getDirectoryHandle(name)) as Directory
    return dir
  }
  async function handle(path: string) {
    return (await directory(parent(path))).getFileHandle(base(path))
  }
  const version = async (f: Blob) =>
    btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))))
  return {
    id: sample ? 'demo' : crypto.randomUUID(),
    name: root.name,
    sample,
    async list(path, hidden, withDates) {
      const items: Entry[] = []
      for await (const e of (await directory(path)).values()) {
        if (!hidden && e.name.startsWith('.')) continue
        const item: Entry = { path: join(path, e.name), dir: e.kind === 'directory' }
        if (withDates && e.kind === 'file') {
          item.modified = await e
            .getFile()
            .then((file) => file.lastModified)
            .catch(() => undefined)
        }
        items.push(item)
      }
      return items
    },
    async read(path) {
      const file = await (await handle(path)).getFile()
      const { size } = file
      if (isImage(path) && size <= 24 * 1024 * 1024)
        return { kind: 'image', content: await asDataURL(file), size, version: await version(file) }
      if (size <= 4 * 1024 * 1024) {
        const buffer = await file.arrayBuffer()
        let text: string | undefined
        try {
          text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer)
        } catch {
          /* binary */
        }
        if (text != null && !text.includes('\0'))
          return { kind: 'text', content: text, version: await version(file), size }
      }
      return { kind: 'other', size }
    },
    async write(path, text, prev) {
      const file = await handle(path)
      if ((await version(await file.getFile())) !== prev)
        throw new Error('文件已被其他程序修改，已暂停保存。')
      const blob = new Blob([text])
      if (blob.size > 4 * 1024 * 1024) throw new Error('文件超过 4 MB，请缩短内容后保存。')
      await writeBlob(file, blob)
      return version(blob)
    },
    async writeImage(path, blob, prev) {
      const file = await handle(path)
      if (!isImage(path) || (await version(await file.getFile())) !== prev)
        throw new Error('图片已被其他程序修改，已暂停保存。')
      await writeBlob(file, blob)
      return version(blob)
    },
    async rename(path, name, prev) {
      const file = await handle(path)
      if (prev && (await version(await file.getFile())) !== prev) throw new Error('文件已被其他程序修改。')
      const dir = await directory(parent(path))
      for await (const item of dir.values()) {
        if (item.name.toLowerCase() === name.toLowerCase()) throw new Error('这个名字已被使用，请换一个。')
      }
      await (file as FileSystemFileHandle & { move(name: string): Promise<void> }).move(name)
    },
    async create(path, data) {
      const dir = await directory(parent(path))
      const name = base(path)
      for await (const item of dir.values()) {
        if (item.name.toLowerCase() === name.toLowerCase()) throw new Error('这个名字已被使用，请换一个。')
      }
      if (data.dir) {
        await dir.getDirectoryHandle(name, { create: true })
        return
      }
      const file = await dir.getFileHandle(name, { create: true })
      await writeBlob(
        file,
        data.image
          ? new Blob([Uint8Array.from(atob(data.image), (c) => c.charCodeAt(0))])
          : (data.text ?? ''),
      )
    },
  }
}
