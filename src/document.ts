import type { Editor } from '@tiptap/core'
import type { EditorState } from '@codemirror/state'
import type { ReadingPosition } from './preferences'
import { type FileData, type Folder, errorText, isNote } from './files'

export type Mode = 'rich' | 'source' | 'preview'

export class LocalDoc {
  readonly id = crypto.randomUUID()
  text = ''
  saved = ''
  error = ''
  mode: Mode = 'source'
  private version = ''
  private prefix = ''
  private newline = '\n'
  private timer?: number
  private pending?: Promise<boolean>
  uploads = Promise.resolve()
  upload?: (file: File) => void
  rich?: { editor: Editor; text: string }
  source?: EditorState
  position?: ReadingPosition
  capture?: () => void
  limited = false
  missing = false
  composing = false
  focus = false
  startWithTitle = false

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
    this.text = this.saved = data.content.slice(this.prefix.length).replaceAll('\r\n', '\n')
    if (isNote(path) && data.size < 512 * 1024) this.mode = 'rich'
  }

  get dirty() {
    return this.text !== this.saved || !!this.pending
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

  edit = (text: string) => {
    this.text = text
    if (!this.dirty && !this.missing) this.error = ''
    clearTimeout(this.timer)
    if (!this.error && this.dirty) this.timer = window.setTimeout(() => void this.flush(), 720)
    this.change()
  }

  show(mode: Mode) {
    this.mode = mode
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
    while (this.saved !== this.text) {
      const snapshot = this.text
      this.version = await this.folder.write(this.path, this.raw(snapshot), this.version)
      this.saved = snapshot
      this.onSaved(this.path)
    }
    return true
  }
}
