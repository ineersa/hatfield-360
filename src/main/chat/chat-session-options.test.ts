import { expect, it } from 'vitest'
import { hatfieldSessionRequest, PLAYBOOK_TOOL } from './chat-session-options'

it('gives a Hatfield chat the chat prompt and workspace instructions as an appended system prompt, and nothing of Claude', () => {
  const request = hatfieldSessionRequest({
    cwd: '/work/repo',
    instructions: 'Run tests with pnpm test.',
    purpose: 'chat'
  })
  expect(Object.keys(request)).toEqual(['cwd', 'mcpServers', 'systemPrompt'])
  expect(request.mcpServers).toEqual([])
  expect(request.systemPrompt?.mode).toBe('append')
  const [block, ...more] = request.systemPrompt?.content ?? []
  expect(more).toEqual([])
  expect(block?.type === 'text' && block.text).toMatch(
    /^# Hatfield 360 workspace chat\n[^]*\n\n# Workspace instructions\n\nRun tests with pnpm test\.$/
  )
  expect(JSON.stringify(request)).not.toContain(PLAYBOOK_TOOL)
})

it('starts the map turn of a Hatfield chat without the chat prompt', () => {
  expect(hatfieldSessionRequest({ cwd: '/work/repo', instructions: '', purpose: 'map' })).toEqual({
    cwd: '/work/repo',
    mcpServers: []
  })
})
