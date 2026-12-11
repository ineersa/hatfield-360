import { describe, expect, it } from 'vitest'
import { CHAT_COMMAND_CAP } from '../../shared/chat-agent-api'
import { chatCommands, chatEventsFor } from './chat-session-updates'

describe('available_commands_update', () => {
  it('becomes the chat command list: name, description and the input hint when there is one', () => {
    expect(
      chatEventsFor({
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: 'explain', description: 'Explain the code around the cursor' },
          { name: 'review', description: 'Review the staged changes', input: { hint: '<focus>' } }
        ]
      })
    ).toEqual([
      {
        kind: 'commands',
        commands: [
          { name: 'explain', description: 'Explain the code around the cursor', hint: null },
          { name: 'review', description: 'Review the staged changes', hint: '<focus>' }
        ]
      }
    ])
  })

  // The agent's process sends whatever it sends: main checks it rather than trusting the type.
  it('leaves out entries that are not well formed and keeps the rest', () => {
    expect(
      chatCommands([
        null,
        'review',
        { description: 'no name' },
        { name: '', description: 'empty name' },
        { name: 'two words', description: "can't be typed as one command" },
        { name: 'x'.repeat(65), description: 'name too long' },
        { name: 'nodescription' },
        { name: 'ok', description: 'kept', input: { hint: 7 } },
        { name: 'ok', description: 'a repeated name' }
      ])
    ).toEqual([{ name: 'ok', description: 'kept', hint: null }])
    expect(chatCommands('not a list')).toEqual([])
  })

  it('keeps at most the cap, and cuts long descriptions', () => {
    const many = Array.from({ length: CHAT_COMMAND_CAP + 5 }, (_, index) => ({
      name: `c${index}`,
      description: 'd'.repeat(600)
    }))
    const commands = chatCommands(many)
    expect(commands).toHaveLength(CHAT_COMMAND_CAP)
    expect(commands.at(-1)?.name).toBe(`c${CHAT_COMMAND_CAP - 1}`)
    expect(commands[0]?.description).toBe(`${'d'.repeat(500)}…`)
  })
})
