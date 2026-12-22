import { describe, expect, it } from 'vitest'
import { workerLaunchArgs } from '../agent-mail/worker-launch-args'
import { taskLaunchPrompt } from './task-launch-prompt'

describe('taskLaunchPrompt', () => {
  it('instructs a TODO task to implement and validate', () => {
    expect(
      taskLaunchPrompt({
        host: 'github.com',
        owner: 'ada',
        repo: 'tool',
        number: 7,
        stage: 'TODO'
      })
    ).toBe(
      'Read task https://github.com/ada/tool/issues/7 (including its acceptance criteria and current workflow status) using your own access, and follow the project instructions and task workflow. This task is in TODO: implement it and run the required validation. Before acting, verify the task and its current status; if the task cannot be verified or its current state contradicts this request, stop and report instead of proceeding. Do not merge or release without explicit approval.'
    )
  })

  it('instructs an IN-PROGRESS task to inspect existing work first, then continue and validate', () => {
    expect(
      taskLaunchPrompt({
        host: 'github.com',
        owner: 'ada',
        repo: 'tool',
        number: 12,
        stage: 'IN-PROGRESS'
      })
    ).toBe(
      'Read task https://github.com/ada/tool/issues/12 (including its acceptance criteria and current workflow status) using your own access, and follow the project instructions and task workflow. This task is IN-PROGRESS: inspect the existing work and current state first, then continue implementation and run the required validation. Before acting, verify the task and its current status; if the task cannot be verified or its current state contradicts this request, stop and report instead of proceeding. Do not merge or release without explicit approval.'
    )
  })

  it('instructs a CODE-REVIEW task to review and report findings without editing', () => {
    expect(
      taskLaunchPrompt({
        host: 'acme.ghe.com',
        owner: 'team',
        repo: 'app.js',
        number: 19,
        stage: 'CODE-REVIEW'
      })
    ).toBe(
      'Read task https://acme.ghe.com/team/app.js/issues/19 (including its acceptance criteria and current workflow status) using your own access, and follow the project instructions and task workflow. This task is in CODE-REVIEW: review the associated changes against the acceptance criteria and report findings without editing files. Before acting, verify the task and its current status; if the task cannot be verified or its current state contradicts this request, stop and report instead of proceeding. Do not merge or release without explicit approval.'
    )
  })

  it('instructs a DONE task to summarize completed work without changing anything', () => {
    expect(
      taskLaunchPrompt({
        host: 'github.com',
        owner: 'ada',
        repo: 'tool',
        number: 25,
        stage: 'DONE'
      })
    ).toBe(
      'Read task https://github.com/ada/tool/issues/25 (including its acceptance criteria and current workflow status) using your own access, and follow the project instructions and task workflow. This task is DONE: summarize the completed work without changing anything. Before acting, verify the task and its current status; if the task cannot be verified or its current state contradicts this request, stop and report instead of proceeding. Do not merge or release without explicit approval.'
    )
  })

  it('encodes the prompt in each provider’s one-time launch argument syntax', () => {
    const prompt = taskLaunchPrompt({
      host: 'github.com',
      owner: 'ada',
      repo: 'tool',
      number: 7,
      stage: 'TODO'
    })
    expect(workerLaunchArgs('hatfield', { prompt })).toEqual({
      options: [`--prompt=${prompt}`],
      last: []
    })
    expect(workerLaunchArgs('agy', { prompt })).toEqual({
      options: [`--prompt-interactive=${prompt}`],
      last: []
    })
    expect(workerLaunchArgs('claude', { prompt })).toEqual({
      options: [],
      last: ['--', prompt]
    })
  })
})
