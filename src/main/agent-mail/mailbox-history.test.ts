import { describe, expect, it } from 'vitest'
import { MAILBOX_LIMIT, type MailboxEntry } from '../../shared/mailbox-api'
import { MailboxHistory } from './mailbox-history'

const entry = (index: number): MailboxEntry => ({
  id: `message-${index}`,
  direction: 'received',
  peer: 'wren-881',
  to: null,
  text: `Message ${index}`,
  replyTo: null,
  sentAt: index,
  delivery: { state: 'delivered' }
})

describe('MailboxHistory', () => {
  it('keeps the latest messages of each peer, dropping the oldest first', () => {
    const history = new MailboxHistory()
    for (let index = 0; index <= MAILBOX_LIMIT; index++) history.add('otter-217', entry(index))
    history.add('heron-042', entry(0))
    const kept = history.of('otter-217')
    expect(kept).toHaveLength(MAILBOX_LIMIT)
    expect(kept[0]?.id).toBe('message-1')
    expect(kept.at(-1)?.id).toBe(`message-${MAILBOX_LIMIT}`)
    expect(history.of('heron-042')).toHaveLength(1)
    // A message dropped from the history has nothing left to settle.
    history.settle('otter-217', 'message-0', { state: 'returned', reason: 'gone' })
    expect(history.of('otter-217').every((each) => each.delivery.state === 'delivered')).toBe(true)
  })
  it('tells each changed mailbox once for a burst of changes, such as a queue handed over', async () => {
    const history = new MailboxHistory()
    const told: string[] = []
    history.subscribe((name) => told.push(name))
    for (let index = 0; index < 3; index++) history.add('otter-217', entry(index))
    history.add('heron-042', entry(0))
    history.settle('otter-217', 'message-1', { state: 'returned', reason: 'closed' })
    expect(told).toEqual([])
    await Promise.resolve()
    expect(told).toEqual(['otter-217', 'heron-042'])
  })
})
