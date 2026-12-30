import { errorText, external } from './files'
import { refreshLinkedImages } from './noteImage'
import { native } from './platform'
import type { Session } from './session'
import { SyncClock, type Schedule } from './syncClock'

export type Config = Schedule & { url: string; branch: string }
export const defaults: Config = { url: '', branch: 'main', idle: 5, interval: 30, paused: false }
export type Choice = 'both' | 'local' | 'remote'
export type Change = {
  path: string
  kind: 'upload' | 'download' | 'deleteLocal' | 'deleteRemote' | 'merge' | 'conflict'
  local?: string
  remote?: string
}
export type Plan = { id: string; history: number; changes: Change[] }
type Snapshot = {
  config?: Config
  head?: string
  remote?: string
  last?: number
  log?: { at: number; text: string }[]
}
type Reply = Snapshot & {
  error?: string
  suggested?: Config
  plan?: Plan
  changed?: string[]
  deleted?: string[]
}
type Mode = 'settings' | 'review' | 'log' | 'disconnect'
type Trigger = 'idle' | 'sync' | 'checkpoint' | 'manual'
type Guard = { current: boolean }

export class WorkspaceSync {
  private clock = new SyncClock()
  private stopped = false
  private leaving = false
  private requested = false
  private firstCheck = false
  private loading = true
  private retryAt = 0
  state: Snapshot = {}
  mode?: Mode
  busy = false
  error = ''
  review?: Plan
  choices: Record<string, Choice> = {}
  draft = { ...defaults }

  constructor(
    private session: Session,
    private guard: Guard,
    private draw: () => void,
    private tree: () => void,
    private notify: (s: string) => void,
  ) {}

  get pending() {
    return !!this.clock.edited || this.state.head !== this.state.remote
  }
  get opening() {
    return this.firstCheck && this.busy && !this.mode
  }
  get enabled() {
    return !!this.state.config
  }
  get label() {
    if (this.busy) return '正在同步…'
    if (this.review) return '有待确认的文件'
    if (this.error) return '同步未完成'
    if (this.state.config?.paused) return '自动同步已暂停'
    if (this.pending) return '有本地修改待同步'
    return this.state.last ? '已同步' : '等待同步'
  }

  private async send(op: string, options: object = {}) {
    if (this.stopped) throw Error('已切换笔记空间。')
    const r = (await native!.postMessage({
      action: 'sync',
      token: this.session.root.token,
      sync: { op, ...options },
    })) as Reply
    if (this.stopped) throw Error('已切换笔记空间。')
    if (!r || r.error) {
      if (r?.log && this.enabled) this.state.log = r.log
      throw Error(r?.error || '无法获取同步结果。')
    }
    if (op !== 'suggest')
      this.state = { config: r.config, last: r.last, head: r.head, remote: r.remote, log: r.log }
    return r
  }

  private async job(work: () => Promise<void>, retry = false) {
    if (this.stopped || this.busy) return
    this.busy = true
    this.error = ''
    this.draw()
    try {
      await work()
    } catch (e) {
      if (this.stopped) return
      this.error = errorText(e)
      if (retry) this.clock.failed(Date.now())
      if (this.mode === 'review') {
        this.review = undefined
        this.mode = 'settings'
      }
    } finally {
      this.busy = false
      if (!this.stopped) this.draw()
    }
  }

  // Recheck a stale plan after a short pause, not on every auto-save.
  private recheck() {
    this.requested = true
    this.retryAt = Date.now() + 1500
  }
  private edit = () => {
    if (!this.enabled || this.stopped) return
    const first = !this.pending
    this.clock.edit(Date.now())
    // A dismissed conflict can go stale while the user keeps writing.
    if (this.review && !this.mode) {
      this.review = undefined
      this.choices = {}
      this.recheck()
      this.draw()
      return
    }
    if (this.requested) this.recheck()
    if (first) this.draw()
  }
  private changed = () => {
    if (!this.enabled || this.stopped) return
    // Both hosts can deliver file notifications after a download has finished.
    // Check the disk at idle in case another app wrote too, without marking
    // our own downloads as unsent edits. Znote saves always call edit directly.
    const now = Date.now()
    if (this.busy || now - this.clock.last < 2000) this.clock.observed = now
    else this.edit()
  }
  start() {
    this.stopped = false
    const start = async () => {
      try {
        await this.send('status')
        if (this.state.config) this.draft = { ...this.state.config }
        this.firstCheck = !!this.state.config && !this.state.config.paused
        this.requested = this.firstCheck
      } catch (e) {
        this.error = errorText(e)
      }
      if (this.stopped) return
      this.loading = false
      this.draw()
      this.tick()
    }
    void start()
    const resume = () => {
      this.requested = true
      this.tick()
    }
    let last = Date.now()
    const beat = () => {
      const now = Date.now()
      if (now - last > 65_000 || now < last) this.requested = true
      last = now
      this.tick()
    }
    const timer = window.setInterval(beat, 3000)
    window.addEventListener('online', resume)
    window.addEventListener('znote:wake', resume)
    window.addEventListener('focus', beat)
    window.addEventListener('znote:edited', this.edit)
    window.addEventListener('znote:changed', this.changed)
    return () => {
      this.stopped = true
      clearInterval(timer)
      window.removeEventListener('online', resume)
      window.removeEventListener('znote:wake', resume)
      window.removeEventListener('focus', beat)
      window.removeEventListener('znote:edited', this.edit)
      window.removeEventListener('znote:changed', this.changed)
    }
  }

  // Status may arrive before the window has finished restoring all tabs.
  onReady() {
    if (this.firstCheck) this.tick()
  }
  private blocked() {
    return (
      this.guard.current ||
      this.session.tabs.some(
        (d) => !external(d.path) && (d.composing || d.titleComposing || d.unsaved || !!d.error),
      )
    )
  }
  private tick() {
    const c = this.state.config
    if (
      this.loading ||
      this.leaving ||
      !c ||
      c.paused ||
      this.busy ||
      this.mode ||
      this.review ||
      this.stopped ||
      document.querySelector('dialog[open]')
    )
      return
    const now = Date.now()
    const trigger = this.requested ? 'sync' : this.clock.due(now, c)
    if (!trigger || now < this.retryAt || this.guard.current) return
    this.requested = false
    void this.exchange(trigger)
  }
  // Do not move focus to another tab or interrupt an IME composition on a timer.
  private async saved() {
    if (!this.guard.current) {
      for (const d of this.session.tabs) {
        if (!external(d.path) && !d.composing && !d.error && !d.saving && d.dirty) await this.session.flush(d)
      }
    }
    return !this.stopped && !this.blocked()
  }
  private async exchange(trigger: Trigger) {
    const manual = trigger === 'manual'
    await this.job(async () => {
      if (!(await this.saved())) {
        if (!manual) {
          this.requested = trigger === 'sync'
          this.retryAt = Date.now() + 4000
          return
        }
        throw Error('请先完成输入并保存有修改的标签页。')
      }
      this.clock.observed = 0
      if (trigger === 'checkpoint' || trigger === 'idle') {
        const revision = this.clock.revision
        const result = await this.send('checkpoint')
        this.clock.saved(revision)
        if (trigger === 'checkpoint') return
        if (result.head === result.remote) {
          this.clock.clear(revision)
          return
        }
      }
      const before = this.clock.revision
      const { plan, last } = await this.send('plan', { manual })
      if (this.leaving) return
      // An edit may already have auto-saved while Git was fetching. In that
      // case dirty is false, but neither the plan nor its conflict preview
      // describes the current notes. Recompare before applying any changes.
      if (
        before !== this.clock.revision ||
        this.blocked() ||
        (document.querySelector('dialog[open]') && !this.mode)
      ) {
        this.recheck()
        if (manual) throw Error('正在编辑或处理文件，已暂缓本次同步。')
        return
      }
      if (!plan) {
        this.clock.success(last || Date.now(), before)
        if (manual) {
          this.mode = undefined
          this.notify('两端已一致')
        }
        return
      }
      const deletions = plan.changes.filter((c) => c.kind.startsWith('delete')).length
      if (plan.changes.some((c) => c.kind === 'conflict') || deletions >= 10) {
        this.present(plan)
        if (!manual) {
          this.mode = undefined
          this.notify('有文件需要确认。点击右下角的云朵查看两边的改动。')
        }
        return
      }
      await this.apply(plan, {}, manual)
    }, true)
    if (this.firstCheck && !this.stopped) {
      this.firstCheck = false
      if (this.error) this.notify('同步未完成，仍可在本地编辑。点击云朵查看原因。')
    }
  }

  private present(plan: Plan) {
    plan.changes.sort((a, b) => Number(b.kind === 'conflict') - Number(a.kind === 'conflict'))
    this.review = plan
    this.mode = 'review'
    this.choices = Object.fromEntries(
      plan.changes.filter((c) => c.kind === 'conflict').map((c) => [c.path, 'both']),
    )
  }

  private async apply(plan: Plan, choices: Record<string, Choice>, manual: boolean) {
    if (this.blocked()) throw Error('有未保存的修改，请保存并重新预览。')
    const revision = this.clock.revision
    // Only the short, local installation runs with file operations excluded.
    // Network I/O never holds the editor lock.
    this.guard.current = true
    const area = document.querySelector<HTMLElement>('.desk')
    const incoming = plan.changes.some((c) => !['upload', 'deleteRemote'].includes(c.kind))
    if (incoming && area) area.inert = true
    try {
      const result = await this.send('apply', { ticket: plan.id, choices, manual })
      this.review = undefined
      if (result.config) this.draft = { ...result.config }
      if (this.mode === 'review') this.mode = 'settings'
      if (result.changed?.length) {
        this.tree()
        const affected = new Set(result.changed)
        for (const doc of this.session.tabs) {
          if (!affected.has(doc.path)) continue
          if (!doc.unsaved && result.deleted?.includes(doc.path)) {
            this.session.close(doc)
          } else await this.session.reload(doc)
        }
        refreshLinkedImages(this.session.root, affected)
      }
    } finally {
      this.guard.current = false
      if (incoming && area) area.inert = false
    }
    const result = await this.send('push', { manual })
    this.clock.success(result.last || Date.now(), revision)
    this.requested = false
    if (manual) {
      this.mode = undefined
      this.notify('同步完成')
    }
  }

  private reopenReview() {
    if (!this.review) return false
    if (this.blocked()) {
      // The user may click the cloud before the next auto-save.
      this.review = undefined
      this.mode = 'settings'
      void this.exchange('manual')
    } else this.show('review')
    return true
  }
  open() {
    if (this.loading || this.reopenReview()) return
    this.mode = 'settings'
    if (this.enabled) {
      this.draft = { ...this.state.config! }
      this.draw()
      return
    }
    this.draft = { ...defaults }
    void this.job(async () => {
      const { suggested } = await this.send('suggest')
      if (suggested) this.draft = { ...suggested }
    })
  }
  close() {
    if (this.busy) return
    if (!this.enabled) this.review = undefined
    this.mode = undefined
    this.draw()
  }
  show(mode: Mode) {
    this.mode = mode
    this.draw()
  }
  back() {
    this.review = undefined
    this.mode = 'settings'
    this.draw()
  }
  manual() {
    if (!this.reopenReview()) void this.exchange('manual')
  }
  async preview() {
    await this.job(async () => {
      if (!(await this.saved())) throw Error('有未保存的修改，请先完成编辑。')
      this.draft.url = this.draft.url.trim()
      this.draft.branch = this.draft.branch.trim()
      const r = await this.send('preview', { config: this.draft })
      if (r.plan) this.present(r.plan)
    })
  }
  async confirm() {
    const p = this.review
    if (!p) return
    await this.job(() => this.apply(p, this.choices, true), true)
  }
  async save(c: Config) {
    await this.job(async () => {
      const wasPaused = this.state.config?.paused
      await this.send('settings', { config: c })
      if (!c.paused && wasPaused) this.requested = true
      this.mode = undefined
    })
  }
  async switchProtocol() {
    await this.job(async () => {
      const { config } = await this.send('protocol', { manual: true, config: this.state.config })
      if (config) this.draft.url = config.url
    })
  }
  async disconnect() {
    await this.job(async () => {
      await this.send('disconnect')
      this.mode = undefined
      this.review = undefined
      this.clock = new SyncClock()
    })
  }
  async leave() {
    if (!this.state.config || this.state.config.paused || this.review || this.stopped || this.busy) return
    // Finish local saves first. Never wait for a slow network to close Znote.
    this.leaving = true
    try {
      await Promise.race([this.send('leave'), new Promise((r) => setTimeout(r, 900))])
    } catch {
      /* Pending commits are checked again when the workspace reopens. */
    } finally {
      this.leaving = false
    }
  }
}
