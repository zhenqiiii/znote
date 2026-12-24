import { base, containsPath, errorText, isNote, parent, relativePath, type Folder } from './files'
import { imageLink } from './attachments'

// Walk folders incrementally so a new query can cancel an old one between reads.
export async function* filesIn(
  folder: Folder,
  hidden: boolean,
  signal?: AbortSignal,
  skip?: (p: string) => void,
) {
  const queue = ['']
  for (const dir of queue) {
    if (signal?.aborted) return
    let entries
    try {
      entries = await folder.list(dir, hidden)
    } catch (error) {
      if (!skip) throw error
      skip(dir)
      continue
    }
    for (const entry of entries) {
      if (signal?.aborted) return
      if (entry.link) continue
      if (!entry.dir) yield entry.path
      else if (base(entry.path) !== '.git') queue.push(entry.path)
    }
  }
}

export function movedPath(path: string, from: string, to?: string) {
  if (!containsPath(from, path)) return path
  return to ? to + path.slice(from.length) : ''
}

// Replace only the destination bytes. Serializing an AST here would also reformat
// unrelated lines, front matter, whitespace and mixed line endings.
export function rewriteLinks(
  text: string,
  note: string,
  from: string,
  to: string,
  insensitive = false,
  imagePath?: (path: string) => string | undefined,
) {
  const next = movedPath(note, from, to)
  const href = (raw: string) => {
    const target = linkTarget(note, raw)
    if (!target) return raw
    const prefix = target.split('/').slice(0, from.split('/').length).join('/')
    const source =
      insensitive && prefix.normalize().toLowerCase() === from.normalize().toLowerCase() ? prefix : from
    const moved = imagePath?.(target) ?? movedPath(target, source, to)
    if (moved === target && parent(note) === parent(next)) return raw
    if (imageLink(note, target) === imageLink(next, moved)) return raw
    const value = (imageLink(next, moved) || '.').replaceAll("'", '%27').replaceAll('&', '%26')
    return value + (raw.match(/[?#].*$/)?.[0] ?? '')
  }
  let result = '',
    last = 0
  for (const { start, raw } of destinations(text)) {
    const link = href(raw)
    if (link === raw) continue
    result += text.slice(last, start) + link
    last = start + raw.length
  }
  return result + text.slice(last)
}

export function linkTarget(note: string, raw: string) {
  return relativePath(note, raw.replace(/\\([()])/g, '$1').replaceAll('&amp;', '&'))
}

type Destination = { start: number; raw: string; image: boolean; label?: string }

// Share the same code, front matter and title exclusions for moves and copies.
export function destinations(text: string) {
  const links: Destination[] = []
  const references = new Set<string>()
  const label = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
  const header = text.match(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/)?.[0] || ''
  const body = text.slice(header.length)
  const token =
    /^(?: {0,3}>[ \t]?)*[ \t]*(`{3,}|~{3,})[^\n]*|<!--[^]*?(?:-->|$)|<(?:(?:pre|code|script|style)\b)[^>]*>[^]*?<\/(?:pre|code|script|style)>|^(?: {4}|\t)[^\n]*|\\.|(`+)|<(?:img|a)\s+(?:"[^"]*"|'[^']*'|[^'">])*>|!?\[(?:\\.|[^\[\]\\]|\[[^\]\n]*\])*\]\(\s*|!\[((?:\\.|[^\[\]\\])*)\](?:\[([^\]\n]*)\])?|^ {0,3}\[([^\]\n]+)\]:[ \t]*/gim
  for (let match; (match = token.exec(body));) {
    const raw = match[0]
    if (match[1]) {
      const fence = match[1]
      const close = new RegExp(
        '^(?: {0,3}>[ \\t]?)*[ \\t]*' + fence[0] + '{' + fence.length + ',}[ \\t]*\\r?$',
        'gm',
      )
      close.lastIndex = token.lastIndex
      if (!close.exec(body)) break
      token.lastIndex = close.lastIndex
    } else if (match[2]) {
      const close = new RegExp('(?<!`)' + raw + '(?!`)', 'g')
      close.lastIndex = token.lastIndex
      if (close.exec(body)) token.lastIndex = close.lastIndex
    } else if (match[3] !== undefined) {
      references.add(label(match[4] || match[3]))
    } else if (/^<(?:img|a)\s/i.test(raw)) {
      const attribute = /^<img/i.test(raw) ? 'src' : 'href'
      for (const attr of raw.matchAll(/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
        if (attr[1].toLowerCase() !== attribute) continue
        const value = attr[2] ?? attr[3] ?? attr[4]
        links.push({
          start:
            header.length + match.index + attr.index! + attr[0].length - value.length - (attr[4] ? 0 : 1),
          raw: value,
          image: attribute === 'src',
        })
        break
      }
    } else if (/^(?:!?\[| {0,3}\[)/.test(raw)) {
      // A clickable image has two destinations, one inside the link label.
      if (raw.startsWith('[') && raw.includes('![')) {
        for (const inner of destinations(raw.slice(1, raw.lastIndexOf(']')))) {
          links.push({ ...inner, start: header.length + match.index + 1 + inner.start })
        }
      }
      const ref = /:\s*$/.test(raw)
      const angle = body[token.lastIndex] === '<'
      const start = token.lastIndex + Number(angle)
      let end = start,
        depth = 0
      for (; end < body.length; end++) {
        const c = body[end]
        if (c === '\\') {
          end++
          continue
        }
        if (angle ? /[>\r\n]/.test(c) : /\s/.test(c)) break
        if (!angle && c === '(') depth++
        if (!angle && c === ')') {
          if (!depth) break
          depth--
        }
      }
      if (angle && body[end] !== '>') continue
      const after = end + Number(angle)
      if (!ref) {
        const suffix = /(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\([^)]*\)))?\s*\)/y
        suffix.lastIndex = after
        if (!suffix.exec(body)) continue
        token.lastIndex = suffix.lastIndex
      } else token.lastIndex = after
      links.push({
        start: header.length + start,
        raw: body.slice(start, end),
        image: raw.startsWith('!'),
        label: ref ? label(match[5]) : undefined,
      })
    }
  }
  for (const link of links) {
    if (link.label && references.delete(link.label)) link.image = true
  }
  return links
}

type Edit = { path: string; next: string; before: string; after: string; version: string }
export async function linkPlan(
  folder: Folder,
  from: string,
  to: string,
  imagePath?: (path: string) => string | undefined,
) {
  const edits: Edit[] = []
  for await (const path of filesIn(folder, true)) {
    if (!isNote(path)) continue
    const data = await folder.read(path)
    if (data.kind !== 'text') continue
    if (!data.content.includes(']') && !data.content.includes('<')) continue
    const after = rewriteLinks(data.content, path, from, to, folder.insensitive, imagePath)
    if (after !== data.content)
      edits.push({
        path,
        next: movedPath(path, from, to),
        before: data.content,
        after,
        version: data.version,
      })
  }
  return edits
}

// Roll back only the versions written by this operation, never a newer external edit.
export async function applyMove(
  folder: Folder,
  edits: Edit[],
  move: () => Promise<void>,
  undo: () => Promise<void>,
) {
  for (const edit of edits) {
    const data = await folder.read(edit.path)
    if (data.kind !== 'text' || data.version !== edit.version)
      throw new Error('「' + edit.path + '」已在外部修改，请重试。')
  }
  await move()
  const written: { edit: Edit; version: string }[] = []
  try {
    for (const edit of edits) {
      const version = await folder.write(edit.next, edit.after, edit.version)
      written.push({ edit, version })
    }
  } catch (error) {
    const failed: string[] = []
    for (const { edit, version } of written.reverse()) {
      try {
        await folder.write(edit.next, edit.before, version)
      } catch {
        failed.push(edit.next)
      }
    }
    try {
      await undo()
    } catch {
      failed.push('原文件位置')
    }
    throw new Error(
      errorText(error) +
        (failed.length ? ' 请检查未能还原的项目「' + failed.join('、') + '」。' : ' 已撤销本次操作。'),
    )
  }
}
