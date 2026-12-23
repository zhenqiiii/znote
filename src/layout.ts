import type { LocalDoc } from './document'

export type Side = 'left' | 'right' | 'top' | 'bottom'
export type Group = { id: string; tabs: LocalDoc[]; selected?: LocalDoc }
export type Divider = { id: string; axis: 'x' | 'y'; ratio: number; first: Layout; second: Layout }
export type Layout = Group | Divider

function group(tabs: LocalDoc[] = [], selected = tabs[0]): Group {
  return { id: crypto.randomUUID(), tabs, selected }
}

function groups(node: Layout): Group[] {
  return 'tabs' in node ? [node] : [...groups(node.first), ...groups(node.second)]
}

// Replacing an empty group with its sibling also removes the redundant divider.
function replace(root: Layout, target: Group, next?: Layout): Layout | undefined {
  if (root === target) return next
  if ('tabs' in root) return root
  const first = replace(root.first, target, next)
  const second = replace(root.second, target, next)
  if (!first || !second) return first ?? second
  root.first = first
  root.second = second
  return root
}

export class WorkspaceLayout {
  current = group()
  root: Layout = this.current
  get groups() {
    return groups(this.root)
  }
  get tabs() {
    return 'tabs' in this.root ? this.root.tabs : this.groups.flatMap((g) => g.tabs)
  }
  get visible() {
    return this.groups.flatMap((g) => g.selected ?? [])
  }

  owner(doc: LocalDoc) {
    return this.groups.find((g) => g.tabs.includes(doc))
  }

  select(doc: LocalDoc) {
    const parent = this.owner(doc)
    if (parent) {
      this.current = parent
      parent.selected = doc
    }
  }

  remove(doc: LocalDoc, keepGroup = false) {
    const parent = this.owner(doc)
    if (!parent) return
    const index = parent.tabs.indexOf(doc)
    parent.tabs = parent.tabs.filter((d) => d !== doc)
    if (parent.selected === doc) parent.selected = parent.tabs[index] ?? parent.tabs.at(-1)
    if (!parent.tabs.length && !keepGroup) this.collapse(parent)
  }

  collapse(empty: Group) {
    if (empty.tabs.length || this.root === empty) return
    this.root = replace(this.root, empty)!
    if (this.current === empty) this.current = this.groups.find((g) => g.selected) ?? this.groups[0]
  }

  move(doc: LocalDoc, target: Group, side?: Side, index = target.tabs.length) {
    const from = this.owner(doc)
    if (!from || !this.groups.includes(target)) return
    const blank = side && from === target && from.tabs.length === 1
    if (!blank) this.remove(doc, from === target)
    if (side && target.tabs.length) {
      const after = side === 'right' || side === 'bottom'
      const added = group(blank ? [] : [doc])
      this.root = replace(this.root, target, {
        id: crypto.randomUUID(),
        axis: side === 'left' || side === 'right' ? 'x' : 'y',
        ratio: 0.5,
        first: after ? target : added,
        second: after ? added : target,
      })!
      this.current = added
    } else {
      target.tabs = target.tabs.slice()
      target.tabs.splice(index, 0, doc)
      target.selected = doc
      this.current = target
    }
  }

  merge() {
    const tabs = this.tabs
    this.current.tabs = tabs
    this.current.selected ??= tabs[0]
    this.root = this.current
  }

  serialize() {
    const save = (node: Layout): unknown =>
      'tabs' in node
        ? {
            tabs: node.tabs.map((d) => d.path),
            selected: node.selected?.path,
            current: node === this.current,
          }
        : { axis: node.axis, ratio: node.ratio, first: save(node.first), second: save(node.second) }
    return this.root === this.current ? '' : JSON.stringify(save(this.root))
  }

  restore(tabs: LocalDoc[], value?: string) {
    // Only distribute files already opened from the saved tab list. Stale layout
    // entries cannot grant file access, duplicate a tab or hide a new file.
    const unused = new Map(tabs.map((doc) => [doc.path, doc]))
    let current: Group | undefined
    function read(node: Record<string, unknown>, depth: number): Layout | undefined {
      if (depth > 48 || !node || typeof node !== 'object') throw new Error()
      if (Array.isArray(node.tabs)) {
        const found: LocalDoc[] = []
        for (const path of node.tabs) {
          const doc = unused.get(path)
          if (doc) {
            found.push(doc)
            unused.delete(path)
          }
        }
        if (!found.length && node.tabs.length) return
        const leaf = group(
          found,
          found.find((d) => d.path === node.selected),
        )
        if (node.current) current = leaf
        return leaf
      }
      if ((node.axis !== 'x' && node.axis !== 'y') || typeof node.ratio !== 'number') throw new Error()
      const first = read(node.first as Record<string, unknown>, depth + 1)
      const second = read(node.second as Record<string, unknown>, depth + 1)
      if (!first || !second) return first ?? second
      return {
        id: crypto.randomUUID(),
        axis: node.axis,
        ratio: Math.max(0.05, Math.min(0.95, node.ratio)),
        first,
        second,
      }
    }
    if (value && tabs.length) {
      try {
        const root = read(JSON.parse(value), 0)
        if (root) {
          this.root = root
          this.current = current ?? this.groups[0]
          this.current.tabs.push(...unused.values())
          this.current.selected ??= this.current.tabs[0]
          return
        }
      } catch {
        /* Restore a single group if the layout is unreadable. */
      }
    }
    this.root = this.current = group(tabs)
  }
}
