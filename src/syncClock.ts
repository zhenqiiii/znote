const minute = 60_000

export type Schedule = { interval: number; idle: number; paused: boolean }

// One clock per active workspace. Editing moves the idle deadline only.
// A full successful exchange moves both deadlines. A local commit does not.
export class SyncClock {
  last = 0
  edited = 0
  observed = 0
  revision = 0
  checkpoint = 0
  retry = 0
  failures = 0

  edit(now: number) {
    this.edited = now
    this.revision++
    this.checkpoint ||= now + 10 * minute
  }

  saved(revision: number) {
    if (revision === this.revision) this.checkpoint = 0
  }

  clear(revision: number) {
    this.saved(revision)
    if (revision === this.revision) this.edited = 0
  }

  success(now: number, revision: number) {
    this.last = now
    this.clear(revision)
    this.retry = this.failures = 0
  }

  failed(now: number) {
    this.retry = now + Math.min(15, 2 ** Math.min(4, this.failures++)) * minute
    if (this.checkpoint && this.checkpoint <= now) this.checkpoint = this.retry
  }

  due(now: number, options: Schedule) {
    if (options.paused) return
    if (this.retry && now >= this.retry) return 'sync'
    if (!this.retry) {
      if (!this.last || now >= this.last + options.interval * minute) return 'sync'
      const activity = Math.max(this.edited, this.observed)
      if (activity && now >= activity + options.idle * minute) return 'idle'
    }
    if (this.checkpoint && now >= this.checkpoint) return 'checkpoint'
  }
}
