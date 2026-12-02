import type { BoundedText, StatusEvent } from '../agent-status/status-protocol'
import { turnCompletedNotice } from './worker-notices'

function reportedText(value: BoundedText | null | undefined): string {
  if (!value) return 'Provider does not report this information.'
  return (
    value.text +
    (value.truncated
      ? `\n[${value.totalLength} characters total; ${value.totalLength - Array.from(value.text).length} omitted.]`
      : '')
  )
}

/** Details complement the existing status snapshots; absent reports never become inferred facts. */
export class WorkerObservation {
  capabilities: string[] = []
  reply: BoundedText | null = null
  replyTurn: string | null = null
  transcript: string | null = null
  lastNotice: string | null = null
  input: Extract<StatusEvent, { kind: 'input.requested' }> | null = null
  ended = false
  pendingWork: boolean | null = null
  turnStartedAt: number | null = null
  #turn: string | null = null
  #settled = new Set<string>()
  #suppressed = false

  cancelled(turnId: string, name: string): string | undefined {
    if (this.#settled.has(turnId)) return undefined
    this.#settled.add(turnId)
    this.pendingWork = false
    this.#suppressed = false
    this.lastNotice = `Worker ${name}'s turn was cancelled by lead.`
    return this.lastNotice
  }

  observe(event: StatusEvent, name: string, queued: boolean): string | undefined {
    let notice: string | undefined
    switch (event.kind) {
      case 'worker.capabilities':
        this.capabilities = event.events
        break
      case 'session.transcript':
        this.transcript = event.path
        break
      case 'session.snapshot':
        if (
          this.#suppressed &&
          !queued &&
          event.turn?.status !== 'working' &&
          event.activeSubagents === 0 &&
          event.backgroundScripts === 0 &&
          !event.schedules?.length &&
          this.reply &&
          this.replyTurn
        ) {
          this.#suppressed = false
          this.pendingWork = false
          this.#settled.add(this.replyTurn)
          notice = turnCompletedNotice(name, this.reply.text, this.reply.totalLength)
        }
        if (event.turn?.status === 'working' && this.#turn !== event.turn.id) {
          this.#turn = event.turn.id
          this.turnStartedAt = Date.now()
          this.pendingWork = null
          this.ended = false
        }
        break
      case 'input.requested':
        if (this.input?.requestId === event.requestId) break
        this.input = event
        notice = `Worker ${name} needs input${event.tool ? ` for ${event.tool}` : ''}:\n${reportedText(event.prompt)}`
        break
      case 'input.resolved':
        if (this.input?.requestId === event.requestId) this.input = null
        break
      case 'turn.ended':
        this.reply = event.response
        this.replyTurn = event.turnId
        this.pendingWork = event.pendingWork
        this.input = null
        this.turnStartedAt = null
        if (this.#settled.has(event.turnId)) break
        if (event.reason === 'completed' && (event.pendingWork === true || queued)) {
          this.#suppressed = true
          break
        }
        this.#suppressed = false
        this.#settled.add(event.turnId)
        if (this.#settled.size > 128)
          this.#settled.delete(this.#settled.values().next().value ?? '')
        if (event.reason === 'completed')
          notice = turnCompletedNotice(name, event.response.text, event.response.totalLength)
        else if (event.reason === 'cancelled')
          notice = `Worker ${name}'s turn was cancelled by ${event.cancelledBy ?? 'an unreported source'}.`
        else notice = `Worker ${name}'s turn failed.\n${reportedText(event.error)}`
        break
      case 'session.ended':
        if (this.ended) break
        this.ended = true
        this.#suppressed = false
        this.input = null
        notice = `Worker ${name}'s session ended: ${event.reason ?? 'provider does not report an exit reason'}.\n${reportedText(event.error)}`
        break
      case 'prompt.submitted':
        notice = `A prompt was submitted in worker ${name}'s pane (${event.origin === 'user' ? 'by the user' : 'origin unknown'}):\n${reportedText(event.text)}`
        break
    }
    if (notice) this.lastNotice = notice
    return notice
  }
}
