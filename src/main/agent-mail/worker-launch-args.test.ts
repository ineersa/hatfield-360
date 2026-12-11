import { describe, expect, it } from 'vitest'
import { expandHome } from '../terminal/agent-shell-command'
import { interruptKey, overridesConversation, workerLaunchArgs } from './worker-launch-args'

describe('workerLaunchArgs', () => {
  it('passes an AGY worker each option joined to its value, so a tilde or dash prompt stays as typed', () => {
    const { options, last } = workerLaunchArgs('agy', {
      resume: '7346ae7c-f1d4-49ff-87a4-882e09609712',
      model: 'gemini-4-neon-high',
      reasoning: 'high',
      prompt: '~/plan.md is stale\n--then report'
    })
    expect(options).toEqual([
      '--conversation=7346ae7c-f1d4-49ff-87a4-882e09609712',
      '--model=gemini-4-neon-high',
      '--effort=high',
      '--prompt-interactive=~/plan.md is stale\n--then report'
    ])
    expect(last).toEqual([])
    expect(options.map((arg) => expandHome(arg, '/home/someone'))).toEqual(options)
  })

  it('interrupts AGY with Ctrl+C, which cancels its turn, and the others with Escape', () => {
    expect(interruptKey('agy')).toBe('\x03')
    expect(interruptKey('claude')).toBe('\x1b')
    expect(interruptKey('hatfield')).toBe('\x1b')
  })

  it('passes a Hatfield worker each option as one argument', () => {
    expect(
      workerLaunchArgs('hatfield', {
        resume: '42',
        model: 'llama_cpp/flash',
        reasoning: 'low',
        prompt: 'fix the test\n--then report'
      })
    ).toEqual({
      options: [
        '--resume=42',
        '--model=llama_cpp/flash',
        '--reasoning=low',
        '--prompt=fix the test\n--then report'
      ],
      last: []
    })
  })

  it('passes a Claude worker its options, and the prompt last after a double dash', () => {
    expect(
      workerLaunchArgs('claude', {
        resume: 'abc',
        model: 'haiku',
        reasoning: 'high',
        prompt: 'fix the test'
      })
    ).toEqual({
      options: ['--resume', 'abc', '--model', 'haiku', '--effort', 'high'],
      last: ['--', 'fix the test']
    })
  })

  it('keeps a Claude prompt that starts with a tilde from expanding to the home folder', () => {
    expect(workerLaunchArgs('claude', { prompt: '~/plan.md is stale' }).last).toEqual([
      '--',
      ' ~/plan.md is stale'
    ])
  })

  it('adds nothing for a resume without a prompt, model or reasoning beyond the conversation', () => {
    expect(workerLaunchArgs('claude', { resume: 'abc' })).toEqual({
      options: ['--resume', 'abc'],
      last: []
    })
    expect(workerLaunchArgs('hatfield', { resume: '42' })).toEqual({
      options: ['--resume=42'],
      last: []
    })
  })
})

describe('overridesConversation', () => {
  it("refuses an AGY profile's own initial prompt, which a resume would submit again", () => {
    expect(overridesConversation('agy', { executable: 'agy', args: ['-i', 'Inspect this'] })).toBe(
      true
    )
    expect(overridesConversation('agy', { executable: 'agy', args: ['-i=Inspect this'] })).toBe(
      true
    )
    expect(
      overridesConversation('agy', { executable: 'agy', args: ['--prompt-interactive=Inspect'] })
    ).toBe(true)
    expect(overridesConversation('agy', { executable: 'agy', args: ['--conversation', 'x'] })).toBe(
      true
    )
    expect(overridesConversation('agy', { executable: 'agy', args: ['--mode', 'auto'] })).toBe(
      false
    )
  })

  it("keeps a wrapper's own -i for the other providers", () => {
    expect(
      overridesConversation('claude', { executable: 'caffeinate', args: ['-i', 'claude'] })
    ).toBe(false)
  })
})
