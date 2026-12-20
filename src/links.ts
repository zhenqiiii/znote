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
export function rewriteLinks(text: string, note: string, from: string, to: string, insensitive = false) {
  const next = movedPath(note, from, to)
  const href = (raw: string) => {
    const target = relativePath(note, raw.replace(/\\([()])/g, '$1').replaceAll('&amp;', '&'))
    if (!target) return raw
    const prefix = target.split('/').slice(0, from.split('/').length).join('/')
    const source =
      insensitive && prefix.normalize().toLowerCase() === from.normalize().toLowerCase() ? prefix : from
    const moved = movedPath(target, source, to)
    if (moved === target && parent(note) === parent(next)) return raw
    if (imageLink(note, target) === imageLink(next, moved)) return raw
    const value = (imageLink(next, moved) || '.').replaceAll("'", '%27').replaceAll('&', '%26')
    return value + (raw.match(/[?#].*$/)?.[0] ?? '')
  }
  const header = text.match(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/)?.[0] || ''
  const body = text.slice(header.length)
  const token =
    /^(?: {0,3}>[ \t]?)*[ \t]*(`{3,}|~{3,})[^\n]*|<!--[^]*?(?:-->|$)|<(?:(?:pre|code|script|style)\b)[^>]*>[^]*?<\/(?:pre|code|script|style)>|^(?: {4}|\t)[^\n]*|\\.|(`+)|<(?:img|a)\s+(?:"[^"]*"|'[^']*'|[^'">])*>|!?\[(?:\\.|[^\[\]\\]|\[[^\]\n]*\])*\]\(\s*|^ {0,3}\[[^\]\n]+\]:[ \t]*/gim
  let result = '',
    last = 0
  const replace = (start: number, value: string) => {
    const link = href(value)
    if (link === value) return
    result += body.slice(last, start) + link
    last = start + value.length
  }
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
    } else if (/^<(?:img|a)\s/i.test(raw)) {
      const attribute = /^<img/i.test(raw) ? 'src' : 'href'
      for (const attr of raw.matchAll(/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
        if (attr[1].toLowerCase() !== attribute) continue
        const value = attr[2] ?? attr[3] ?? attr[4]
        replace(match.index + attr.index! + attr[0].length - value.length - (attr[4] ? 0 : 1), value)
        break
      }
    } else if (/^(?:!?\[| {0,3}\[)/.test(raw)) {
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
      replace(start, body.slice(start, end))
    }
  }
  return header + result + body.slice(last)
}

type Edit = { path: string; next: string; before: string; after: string; version: string }
export async function linkPlan(folder: Folder, from: string, to: string) {
  const edits: Edit[] = []
  for await (const path of filesIn(folder, true)) {
    if (!isNote(path)) continue
    const data = await folder.read(path)
    if (data.kind !== 'text') continue
    if (!data.content.includes(']') && !data.content.includes('<')) continue
    const after = rewriteLinks(data.content, path, from, to, folder.insensitive)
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
