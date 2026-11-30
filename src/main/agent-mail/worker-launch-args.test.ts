import { describe, expect, it } from 'vitest'
import { workerLaunchArgs } from './worker-launch-args'

describe('workerLaunchArgs', () => {
  it('passes a Hatfield worker each option as one argument', () => {
    expect(
      workerLaunchArgs('hatfield', {
        resume: '42',
        model: 'llama_cpp/flash',
        reasoning: 'low',
        prompt: 'fix the test\n--then report'
      })
    ).toEqual([
      '--resume=42',
      '--model=llama_cpp/flash',
      '--reasoning=low',
      '--prompt=fix the test\n--then report'
    ])
  })

  it('passes a Claude worker its options, then the prompt as the bare argument', () => {
    expect(
      workerLaunchArgs('claude', {
        resume: 'abc',
        model: 'haiku',
        reasoning: 'high',
        prompt: 'fix the test'
      })
    ).toEqual(['--resume', 'abc', '--model', 'haiku', '--effort', 'high', 'fix the test'])
  })

  it('keeps a Claude prompt that starts with a dash from reading as an option', () => {
    expect(workerLaunchArgs('claude', { prompt: '--help me' })).toEqual([' --help me'])
    expect(workerLaunchArgs('claude', { prompt: '~/plan.md is stale' })).toEqual([
      ' ~/plan.md is stale'
    ])
  })

  it('adds nothing for a resume without a prompt, model or reasoning beyond the conversation', () => {
    expect(workerLaunchArgs('claude', { resume: 'abc' })).toEqual(['--resume', 'abc'])
    expect(workerLaunchArgs('hatfield', { resume: '42' })).toEqual(['--resume=42'])
  })
})
