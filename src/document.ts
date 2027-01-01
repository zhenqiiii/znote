import type { Editor } from '@tiptap/core'
import type { EditorState } from '@codemirror/state'
import type { ReadingPosition } from './preferences'
import { type FileData, type Folder, errorText, isHtml, isNote, noteTitle } from './files'

export type Mode = 'rich' | 'source' | 'preview'

export class LocalDoc {
  readonly id = crypto.randomUUID()
  private content: string | (() => string) = ''
  revision = 0
  saved = ''
  error = ''
  mode: Mode = 'source'
  // Never persist permission to run scripts, or carry it over to edited HTML.
  interactive = false
  private version = ''
  private prefix = ''
  private newline = '\n'
  private timer?: number
  private pending?: Promise<boolean>
  uploads = Promise.resolve()
  upload?: (file: File) => void
  rich?: { editor: Editor; text: string }
  source?: EditorState
  // Only an in-place mode switch needs the block's position on screen.
  position?: ReadingPosition & { blockTop?: number }
  capture?: (nextMode?: Mode) => void
  limited = false
  missing = false
  private inComposition = false
  focus = false
  focusTitle = false
  titleComposing = false
  private editingTitle = false
  private titleDraft?: string

  // The title is a pending file rename. It never enters the Markdown save or undo history.
  get title() {
    return this.titleDraft ?? noteTitle(this.path)
  }
  get titleDirty() {
    return this.titleDraft !== undefined
  }
  get titleReady() {
    return this.titleDirty && !this.editingTitle && !this.titleComposing
  }
  setTitleFocus(active: boolean) {
    this.editingTitle = active
    if (!active) this.titleComposing = false
    if (this.titleDirty) this.change()
  }
  editTitle(value?: string) {
    this.titleDraft = value === noteTitle(this.path) ? undefined : value
    this.change()
  }
  get unsaved() {
    return this.dirty || this.titleDirty
  }

  dispose() {
    clearTimeout(this.timer)
    this.rich?.editor.destroy()
    this.rich = undefined
    this.source = undefined
  }

  conflict(reason: string) {
    clearTimeout(this.timer)
    this.error = reason
    this.change()
  }

  constructor(
    readonly folder: Folder,
    public path: string,
    readonly data: FileData,
    private change: () => void,
    private onSaved: (path: string) => void,
  ) {
    if (data.kind !== 'text') return
    this.version = data.version
    this.prefix = data.content.startsWith('\uFEFF') ? '\uFEFF' : ''
    this.newline = data.content.includes('\r\n') ? '\r\n' : '\n'
    this.content = this.saved = data.content.slice(this.prefix.length).replaceAll('\r\n', '\n')
    if (isHtml(path)) this.mode = 'preview'
    else if (isNote(path) && data.size < 512 * 1024) this.mode = 'rich'
  }

  // Edits are immediately dirty. Only serialize when a consumer actually needs
  // Markdown, including saves, mode changes, search, export and closing a tab.
  get text(): string {
    if (typeof this.content === 'function') this.content = this.content()
    return this.content
  }

  get dirty() {
    return this.content !== this.saved || !!this.pending
  }
  get saving() {
    return !!this.pending
  }
  get savedVersion() {
    return this.version || undefined
  }
  raw(text = this.text) {
    return this.prefix + text.replaceAll('\n', this.newline)
  }

  get composing() {
    return this.inComposition
  }
  set composing(active: boolean) {
    if (this.inComposition === active) return
    this.inComposition = active
    // The last text update can arrive before compositionend, with no further edit.
    this.scheduleSave()
  }

  private scheduleSave() {
    clearTimeout(this.timer)
    if (!this.composing && !this.error && this.dirty)
      this.timer = window.setTimeout(() => void this.flush(), 720)
  }

  edit = (text: string | (() => string)) => {
    this.interactive = false
    this.content = text
    this.revision++
    if (this.error && !this.missing && !this.pending && this.text === this.saved) this.error = ''
    this.scheduleSave()
    this.change()
  }

  show(mode: Mode) {
    // Capture while the current mode's styles still determine the layout.
    this.capture?.(mode)
    this.mode = mode
    this.change()
  }

  toggleInteraction() {
    this.interactive = !this.interactive
    this.change()
  }

  // A slow disk write can finish after another keystroke. Only advance the saved
  // snapshot to the bytes acknowledged by that write, then drain newer edits.
  flush = async (): Promise<boolean> => {
    clearTimeout(this.timer)
    if (this.pending) return this.pending
    if (!this.dirty) {
      if (this.missing) return true
      this.error = ''
      this.change()
      return true
    }
    this.pending = this.drain()
      .catch((e) => {
        this.error = errorText(e)
        return false
      })
      .finally(() => {
        this.pending = undefined
        this.change()
      })
    this.change()
    return this.pending
  }

  private async drain() {
    this.error = ''
    // A new composition can start while the previous snapshot is being written.
    while (!this.composing && this.saved !== this.text) {
      const snapshot = this.text
      this.version = await this.folder.write(this.path, this.raw(snapshot), this.version)
      this.saved = snapshot
      this.onSaved(this.path)
    }
    return !this.composing
  }
}
