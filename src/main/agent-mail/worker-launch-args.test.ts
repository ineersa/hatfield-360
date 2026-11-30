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
