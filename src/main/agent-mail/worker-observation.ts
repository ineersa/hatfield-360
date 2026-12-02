import type { BoundedText, SessionContext, StatusEvent } from '../agent-status/status-protocol'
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

export function reportedText(value: BoundedText | null | undefined): string {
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
  #context: SessionContext | null = null
  #model: string | null = null
  #session: string | null = null
  #epoch: number | null = null
  #contextNotified = false

  get reportedStatus() {
    const context = this.#context
    return {
      contextUsed:
        context === null
          ? null
          : {
              ...context,
              percent:
                context.windowTokens === null
                  ? null
                  : Math.min(
                      100,
                      Number((BigInt(context.usedTokens) * 100n) / BigInt(context.windowTokens))
                    )
            },
      model: this.#model,
      unavailable: [
        ...(context === null ? ['contextUsed'] : []),
        ...(this.#model === null ? ['model'] : [])
      ]
    }
  }
  reply: BoundedText | null = null
  replyTurn: string | null = null
  replyReason: 'completed' | 'failed' | 'cancelled' | null = null
  replyLengthKnown = true
  transcript: string | null = null
  lastNotice: string | null = null
  lastError: BoundedText | null = null
  exitReason: string | null = null
  #activeInputs = new Map<string, Extract<StatusEvent, { kind: 'input.requested' }>>()
  inputOverflow = false
  get input() {
    return this.#activeInputs.values().next().value ?? null
  }
  get inputCount() {
    return this.#activeInputs.size
  }
  ended = false
  endNotified = false
  pendingWork: boolean | null = null
  turnStartedAt: number | null = null
  state: MailAgent['state'] | undefined
  #turn: string | null = null
  #terminal: string | null = null
  #settled = new Set<string>()
  #inputs = new Set<string>()
  #backgroundKinds = new Set<'subagents' | 'scripts' | 'schedules'>()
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
    this.#context = null
    this.#model = null
    this.#contextNotified = false
    this.ended = true
    this.state = 'idle'
    this.turnStartedAt = null
    this.pendingWork = false
    this.#activeInputs.clear()
    this.inputOverflow = false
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
    this.reply = null
    this.replyTurn = turnId
    this.replyReason = 'cancelled'
    this.replyLengthKnown = true
    this.state = 'idle'
    this.turnStartedAt = null
    this.pendingWork = false
    this.#activeInputs.clear()
    this.inputOverflow = false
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
    this.state =
      this.input || this.inputOverflow
        ? 'needs-input'
        : this.pendingWork === true
          ? 'working'
          : 'idle'
    this.turnStartedAt = null
    if (this.#settled.has(turn)) return undefined
    if (
      reason === 'completed' &&
      (this.pendingWork === true || queued || this.input !== null || this.inputOverflow)
    ) {
      this.#suppressed = { turn, background: this.pendingWork === true }
      return undefined
    }
    this.#suppressed = null
    remember(this.#settled, turn)
    if (this.pendingWork === false) this.#backgroundKinds.clear()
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

  observe(
    event: StatusEvent,
    name: string,
    queued: boolean,
    legacy = false,
    baseline = false,
    closing = false
  ): string | undefined {
    if (this.#session !== event.sessionId || this.#epoch !== event.sessionEpoch) {
      this.#context = null
      this.#model = null
      this.#contextNotified = false
      this.#session = event.sessionId
      this.#epoch = event.sessionEpoch
    }
    let contextNotice: string | undefined
    let notice: string | undefined
    switch (event.kind) {
      case 'worker.capabilities':
        this.capabilities = event.events
        break
      case 'session.transcript':
        this.transcript = event.path
        break
      case 'session.snapshot': {
        this.#context = event.context ?? null
        this.#model = event.model ?? null
        const context = this.reportedStatus.contextUsed
        if (context?.percent !== null && context?.percent !== undefined) {
          if (context.percent < 80) this.#contextNotified = false
          else if (!this.#contextNotified) {
            this.#contextNotified = true
            contextNotice = `Worker ${name} has used ${context.percent}% of its context (${context.usedTokens} of ${context.windowTokens} tokens).`
          }
        }
        const turn = event.turn
        const positive =
          (event.activeSubagents ?? 0) > 0 ||
          (event.backgroundScripts ?? 0) > 0 ||
          (event.schedules?.length ?? 0) > 0
        if (turn?.status === 'working' && this.#turn !== turn.id) {
          this.#turn = turn.id
          this.#terminal = null
          this.#suppressed = null
          this.turnStartedAt = Date.now()
          this.pendingWork = null
          this.#backgroundKinds.clear()
          this.ended = false
          this.endNotified = false
          this.state = 'working'
        }
        if ((event.activeSubagents ?? 0) > 0) this.#backgroundKinds.add('subagents')
        if ((event.backgroundScripts ?? 0) > 0) this.#backgroundKinds.add('scripts')
        if ((event.schedules?.length ?? 0) > 0) this.#backgroundKinds.add('schedules')
        const schedulesEmpty = Array.isArray(event.schedules) && event.schedules.length === 0
        const empty =
          !positive &&
          ((event.activeSubagents === 0 && event.backgroundScripts === 0 && schedulesEmpty) ||
            (this.#backgroundKinds.size > 0 &&
              [...this.#backgroundKinds].every((kind) =>
                kind === 'subagents'
                  ? event.activeSubagents === 0
                  : kind === 'scripts'
                    ? event.backgroundScripts === 0
                    : schedulesEmpty
              )))
        if (event.attention || this.input || this.inputOverflow) this.state = 'needs-input'
        else if (
          turn?.status === 'working' &&
          this.#terminal !== turn.id &&
          !this.input &&
          !this.inputOverflow
        )
          this.state = 'working'
        else if (this.#terminal === turn?.id && !this.input && !this.inputOverflow)
          this.state = positive || this.pendingWork === true ? 'working' : 'idle'
        if (
          legacy &&
          turn &&
          (turn.status === 'completed' || turn.status === 'failed' || turn.status === 'cancelled')
        ) {
          const sameReply = this.replyTurn === turn.id
          if (
            !sameReply ||
            (turn.response !== undefined && (!this.replyLengthKnown || this.reply === null))
          ) {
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
          this.pendingWork = positive
            ? true
            : empty
              ? false
              : sameReply && this.pendingWork === true
                ? true
                : null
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
          !this.inputOverflow &&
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
        if (this.#activeInputs.size < 128) this.#activeInputs.set(event.requestId, event)
        else this.inputOverflow = true
        this.state = 'needs-input'
        notice = `Worker ${name} needs input (${event.inputType})${event.tool ? ` for ${event.tool}` : ''}:\n${reportedText(event.prompt)}`
        break
      case 'input.resolved':
        if (this.#activeInputs.delete(event.requestId)) {
          this.state =
            this.input || this.inputOverflow
              ? 'needs-input'
              : this.#turn === null
                ? 'starting'
                : this.#terminal === this.#turn && this.pendingWork !== true
                  ? 'idle'
                  : 'working'
          if (
            !this.input &&
            !this.inputOverflow &&
            this.#suppressed &&
            !this.#suppressed.background &&
            !queued
          )
            notice = this.#finish(name, this.#suppressed.turn, 'completed', false, null)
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
    if (baseline) notice = undefined
    if (contextNotice) notice = notice ? `${contextNotice}\n${notice}` : contextNotice
    if (notice) this.lastNotice = notice
    return closing ? contextNotice : notice
  }
}
