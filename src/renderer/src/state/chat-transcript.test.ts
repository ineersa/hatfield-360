import { expect, it } from 'vitest'
import type { ChatEventBody } from '../../../shared/chat-agent-api'
import { applyChatEvent, type ChatItem, withPermissionAnswer } from './chat-transcript'

const asks = (requestId: string): ChatEventBody => ({
  kind: 'permission',
  requestId,
  toolCallId: 'write',
  title: 'Write notes.txt',
  options: []
})

it('an agent that ends takes its waiting permission request with it, and keeps the answers given', () => {
  let items: ChatItem[] = applyChatEvent([], asks('first'), 'Claude')
  items = withPermissionAnswer(items, 'first', 'Yes')
  items = applyChatEvent(items, asks('second'), 'Claude')
  items = applyChatEvent(items, { kind: 'ended' }, 'Claude')
  expect(items.map((item) => (item.kind === 'permission' ? item.answer : item.kind))).toEqual([
    'Yes',
    'Cancelled',
    'notice'
  ])
})
