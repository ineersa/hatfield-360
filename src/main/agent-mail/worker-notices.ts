import { MAIL_LEAD_ADDRESS } from './agent-mail-protocol'

/** The status events' reply limit, in characters. */
const REPLY_LIMIT = 2000

/** The line a copy of mail between two workers starts with. */
export const COPY_NOTE =
  'Copy: this message is between two of your workers, not addressed to you. It needs no answer unless something is going wrong.'

/** A worker's first prompt: what it is, then its lead's task. */
export function workerPrompt(task: string): string {
  return [
    'You are a worker: another assistant in Hatfield 360, your lead, started you for the task below.',
    `When your turn ends, your lead is sent your final reply by itself, up to ${REPLY_LIMIT} characters: don't also message it the result. Put a longer result in a file and name it in that reply.`,
    `Use message_peer, addressed to "${MAIL_LEAD_ADDRESS}", only for a question you need answered to go on. Messages you send to your lead's other workers are copied to it.`,
    '',
    'Task from your lead:',
    task
  ].join('\n')
}

export function turnCompletedNotice(worker: string, response: string | undefined): string {
  if (response === undefined) return `Worker ${worker} finished its turn without a reply.`
  const cut =
    Array.from(response).length >= REPLY_LIMIT
      ? `\n\n(The reply is at the ${REPLY_LIMIT}-character limit and may be cut. Ask ${worker} for the rest.)`
      : ''
  return `Worker ${worker} finished its turn. Its reply:\n\n${response}${cut}`
}

export function turnFailedNotice(worker: string): string {
  return `Worker ${worker}'s turn failed. Message it to find out why, or close it with close_worker.`
}

export function workerClosedNotice(worker: string, resumable: boolean): string {
  return resumable
    ? `Worker ${worker} closed. resume_worker reopens it with its conversation.`
    : `Worker ${worker} closed before its session started, so it can't be resumed.`
}
