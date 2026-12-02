import type { BoundedText, StatusEvent } from '../agent-status/status-protocol'
import type { MailAgent } from './agent-mail-protocol'
import { turnCompletedNotice } from './worker-notices'

export function matchesDeliveredText(
  report: BoundedText,
  delivered: { text: string; totalLength: number }
): boolean {
  return (
    report.totalLength === delivered.totalLength &&
    (report.truncated ? delivered.text.startsWith(report.text) : delivered.text === report.text)
  )
}

function reportedText(value: BoundedText | null | undefined): string {
  if (!value) return 'Provider does not report this information.'
  return (
    value.text +
    (value.truncated
      ? `\n[${value.totalLength} characters total; ${value.totalLength - Array.from(value.text).length} omitted.]`
      : '')
  )
}

function remember(set: Set<string>, id: string): void {
  set.add(id)
  if (set.size > 128) set.delete(set.values().next().value ?? '')
}

/** Details complement snapshots; unavailable reports never become inferred facts. */
export class WorkerObservation {
  capabilities: string[] = []
  reply: BoundedText | null = null
  replyTurn: string | null = null
  replyReason: 'completed' | 'failed' | 'cancelled' | null = null
  replyLengthKnown = true
  transcript: string | null = null
  lastNotice: string | null = null
  lastError: BoundedText | null = null
  exitReason: string | null = null
  input: Extract<StatusEvent, { kind: 'input.requested' }> | null = null
  ended = false
  endNotified = false
  pendingWork: boolean | null = null
  turnStartedAt: number | null = null
  state: MailAgent['state'] | undefined
  #turn: string | null = null
  #terminal: string | null = null
  #settled = new Set<string>()
  #inputs = new Set<string>()
  #suppressed: { turn: string; background: boolean } | null = null

  retained(): WorkerObservation {
    const copy = new WorkerObservation()
    copy.reply = this.reply
    copy.replyTurn = this.replyTurn
    copy.replyReason = this.replyReason
    copy.replyLengthKnown = this.replyLengthKnown
    copy.transcript = this.transcript
    copy.lastNotice = this.lastNotice
    copy.lastError = this.lastError
    return copy
  }

  closed(reason?: string, error?: string): void {
    this.ended = true
    this.state = 'idle'
    this.turnStartedAt = null
    this.pendingWork = false
    this.input = null
    this.#suppressed = null
    if (reason !== undefined) this.exitReason = reason
    if (error !== undefined)
      this.lastError = {
        text: Array.from(error).slice(0, 4000).join(''),
        totalLength: Array.from(error).length,
        truncated: Array.from(error).length > 4000
      }
  }

  cancelled(turnId: string, name: string): string | undefined {
    if (this.#settled.has(turnId)) return undefined
    remember(this.#settled, turnId)
    this.#terminal = turnId
    this.state = 'idle'
    this.turnStartedAt = null
    this.pendingWork = false
    this.input = null
    this.#suppressed = null
    this.lastNotice = `Worker ${name}'s turn was cancelled by lead.`
    return this.lastNotice
  }

  #finish(
    name: string,
    turn: string,
    reason: 'completed' | 'failed' | 'cancelled',
    queued: boolean,
    cancelledBy: string | null
  ): string | undefined {
    this.#turn = turn
    this.#terminal = turn
    this.state = this.pendingWork === true ? 'working' : 'idle'
    this.input = null
    this.turnStartedAt = null
    if (this.#settled.has(turn)) return undefined
    if (reason === 'completed' && (this.pendingWork === true || queued)) {
      this.#suppressed = { turn, background: this.pendingWork === true }
      return undefined
    }
    this.#suppressed = null
    remember(this.#settled, turn)
    if (reason === 'completed')
      return turnCompletedNotice(
        name,
        this.reply?.text,
        this.replyLengthKnown ? this.reply?.totalLength : undefined
      )
    if (reason === 'cancelled')
      return `Worker ${name}'s turn was cancelled by ${cancelledBy ?? 'an unreported source'}.`
    return `Worker ${name}'s turn failed.\n${reportedText(this.lastError)}`
  }

  observe(event: StatusEvent, name: string, queued: boolean, legacy = false): string | undefined {
    let notice: string | undefined
    switch (event.kind) {
      case 'worker.capabilities':
        this.capabilities = event.events
        break
      case 'session.transcript':
        this.transcript = event.path
        break
      case 'session.snapshot': {
        const turn = event.turn
        const positive =
          (event.activeSubagents ?? 0) > 0 ||
          (event.backgroundScripts ?? 0) > 0 ||
          (event.schedules?.length ?? 0) > 0
        const empty =
          event.activeSubagents === 0 && event.backgroundScripts === 0 && !event.schedules?.length
        if (turn?.status === 'working' && this.#turn !== turn.id) {
          this.#turn = turn.id
          this.#terminal = null
          this.#suppressed = null
          this.turnStartedAt = Date.now()
          this.pendingWork = null
          this.ended = false
          this.endNotified = false
          this.state = 'working'
        }
        if (event.attention) this.state = 'needs-input'
        else if (this.#terminal === turn?.id && !this.input)
          this.state = positive || this.pendingWork === true ? 'working' : 'idle'
        if (
          legacy &&
          turn &&
          (turn.status === 'completed' || turn.status === 'failed' || turn.status === 'cancelled')
        ) {
          if (this.replyTurn !== turn.id || turn.response !== undefined) {
            this.reply =
              turn.response === undefined
                ? null
                : {
                    text: turn.response,
                    totalLength: Array.from(turn.response).length,
                    truncated: false
                  }
            this.replyTurn = turn.id
            this.replyReason = turn.status
            this.replyLengthKnown = false
          }
          this.pendingWork = positive ? true : empty ? false : null
          notice = this.#finish(
            name,
            turn.id,
            turn.status,
            queued || event.attention !== null,
            null
          )
          if (event.attention) this.state = 'needs-input'
        }
        const suppressed = this.#suppressed
        if (
          suppressed &&
          turn?.id === suppressed.turn &&
          turn.status === 'completed' &&
          !event.attention &&
          !this.input &&
          !queued &&
          !positive &&
          (empty || !suppressed.background)
        ) {
          this.pendingWork = false
          notice = this.#finish(name, turn.id, 'completed', false, null)
        }
        break
      }
      case 'input.requested':
        if (this.#inputs.has(event.requestId)) break
        remember(this.#inputs, event.requestId)
        this.input = event
        this.state = 'needs-input'
        notice = `Worker ${name} needs input${event.tool ? ` for ${event.tool}` : ''}:\n${reportedText(event.prompt)}`
        break
      case 'input.resolved':
        if (this.input?.requestId === event.requestId) {
          this.input = null
          this.state =
            this.#turn === null ? 'starting' : this.#terminal === this.#turn ? 'idle' : 'working'
        }
        break
      case 'turn.ended':
        this.reply = event.response
        this.replyTurn = event.turnId
        this.replyReason = event.reason
        this.replyLengthKnown = true
        this.pendingWork = event.pendingWork
        this.lastError = event.error
        notice = this.#finish(name, event.turnId, event.reason, queued, event.cancelledBy)
        break
      case 'session.ended':
        if (this.ended) break
        this.closed(event.reason ?? undefined)
        if (event.error) this.lastError = event.error
        if (
          typeof event.reason === 'string' ||
          (event.error !== undefined && event.error !== null)
        ) {
          this.endNotified = true
          notice = `Worker ${name}'s session ended: ${event.reason ?? 'provider does not report an exit reason'}.\n${reportedText(this.lastError)}`
        }
        break
      case 'prompt.submitted':
        notice = `A prompt was submitted in worker ${name}'s pane (${event.origin === 'user' ? 'by the user' : 'origin unknown'}):\n${reportedText(event.text)}`
        break
    }
    if (notice) this.lastNotice = notice
    return notice
  }
}
