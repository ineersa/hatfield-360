import { describe, expect, it } from 'vitest'
import { taskLaunchPrompt } from './task-launch-prompt'

describe('taskLaunchPrompt', () => {
  it('builds the fixed instruction with URL, workflow verification, no-merge guard, and TODO action', () => {
    expect(taskLaunchPrompt('https://github.com/ada/tool/issues/7', 'TODO')).toBe(
      'Read task https://github.com/ada/tool/issues/7 (including its acceptance criteria and current workflow status) using your own access, and follow the project instructions and task workflow. This task is in TODO: implement it and run the required validation. Before acting, verify the task and its current status; if the task cannot be verified or its current state contradicts this request, stop and report instead of proceeding. Do not merge or release without explicit approval.'
    )
  })

  it('uses distinct fixed stage actions for IN-PROGRESS, CODE-REVIEW and DONE', () => {
    const inProgress = taskLaunchPrompt('https://github.com/ada/tool/issues/12', 'IN-PROGRESS')
    expect(inProgress).toContain('Read task https://github.com/ada/tool/issues/12 ')
    expect(inProgress).toContain(
      'This task is IN-PROGRESS: inspect the existing work and current state first, then continue implementation and run the required validation.'
    )

    const review = taskLaunchPrompt('https://acme.ghe.com/team/app.js/issues/19', 'CODE-REVIEW')
    expect(review).toContain('Read task https://acme.ghe.com/team/app.js/issues/19 ')
    expect(review).toContain(
      'This task is in CODE-REVIEW: review the associated changes against the acceptance criteria and report findings without editing files.'
    )

    const done = taskLaunchPrompt('https://github.com/ada/tool/issues/25', 'DONE')
    expect(done).toContain('Read task https://github.com/ada/tool/issues/25 ')
    expect(done).toContain(
      'This task is DONE: summarize the completed work without changing anything.'
    )
  })
})
