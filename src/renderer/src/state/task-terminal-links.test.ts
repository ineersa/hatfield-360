import { describe, expect, it } from 'vitest'
import type { StageTasks, Task } from '../../../shared/task-board-api'
import type { BoardRepository } from './task-board-sync'
import {
  linkedTaskPlace,
  revealHolds,
  linksAfterRead,
  linkTerminal,
  type TaskTerminalLink
} from './task-terminal-links'

const task = (number: number): Task => ({
  number,
  title: `Task ${number}`,
  body: '',
  excerpt: '',
  url: `https://github.com/team/app/issues/${number}`,
  closed: false,
  updatedAt: '2026-12-15T10:00:00Z',
  stage: 'IN-PROGRESS',
  author: null,
  assignees: [],
  pullRequests: [],
  branches: []
})

const stage = (tasks: Task[]): StageTasks => ({ tasks, total: tasks.length, dropped: 0 })

const listed = (
  id: string,
  viewer: string,
  readAt: number,
  numbers: number[]
): BoardRepository => ({
  id,
  name: id,
  url: `https://github.com/${id}`,
  field: 'Workflow',
  projects: ['app'],
  pinned: false,
  status: 'listed',
  viewer,
  otherOptions: [],
  stages: {
    TODO: stage([]),
    'IN-PROGRESS': stage(numbers.map(task)),
    'CODE-REVIEW': stage([]),
    DONE: stage([])
  },
  readAt
})

const link = (repository: string, viewer: string, number: number, terminalId: string) => ({
  repository,
  viewer,
  number,
  terminalId,
  generation: 1
})

describe('linkTerminal', () => {
  it('moves a terminal linked to another task only when asked to, and tells issue numbers of two repositories apart', () => {
    const links: TaskTerminalLink[] = [link('team/app', 'octo', 7, 'pty-1')]
    const other = link('team/api', 'octo', 7, 'pty-1')

    expect(linkTerminal(links, other, false)).toBe('linked-elsewhere')
    expect(linkTerminal(links, other, true)).toEqual([other])
    // A second terminal for the same task: both stay.
    expect(linkTerminal(links, link('team/app', 'octo', 7, 'pty-2'), false)).toEqual([
      link('team/app', 'octo', 7, 'pty-1'),
      link('team/app', 'octo', 7, 'pty-2')
    ])
  })
})

describe('linksAfterRead', () => {
  it('drops the links of a repository read by another account, gone from the board or no longer readable', () => {
    const links = [
      link('team/app', 'octo', 1, 'kept'),
      link('team/app', 'someone-else', 2, 'other-account'),
      link('team/gone', 'octo', 3, 'removed'),
      link('team/locked', 'octo', 4, 'no-access'),
      link('team/flaky', 'octo', 5, 'passing-failure')
    ]
    const repositories: BoardRepository[] = [
      listed('Team/App', 'Octo', 1000, [1]),
      {
        id: 'team/locked',
        name: 'locked',
        url: 'https://github.com/team/locked',
        field: 'Workflow',
        projects: ['locked'],
        pinned: false,
        status: 'problem',
        problem: 'inaccessible',
        message: 'The repository can’t be read.',
        viewer: 'octo',
        readAt: null
      },
      {
        id: 'team/flaky',
        name: 'flaky',
        url: 'https://github.com/team/flaky',
        field: 'Workflow',
        projects: ['flaky'],
        pinned: false,
        status: 'problem',
        problem: 'unavailable',
        message: 'GitHub didn’t answer in time.',
        viewer: null,
        readAt: null
      }
    ]

    expect(linksAfterRead(links, repositories).map((each) => each.terminalId)).toEqual([
      'kept',
      'passing-failure'
    ])
  })
})

describe('linkedTaskPlace', () => {
  const ref = { repository: 'team/app', viewer: 'octo', number: 7 }

  it('finds the task in a confirmed read, however long ago the list was cached', () => {
    expect(linkedTaskPlace(ref, [listed('team/app', 'octo', 1, [7])])).toEqual({
      kind: 'open',
      repository: 'team/app',
      stage: 'IN-PROGRESS'
    })
  })

  it('tells a task the read didn’t include from one the account can’t see', () => {
    expect(linkedTaskPlace(ref, [listed('team/app', 'octo', 3000, [8])])).toEqual({
      kind: 'not-read'
    })
    expect(linkedTaskPlace(ref, [listed('team/app', 'hubot', 3000, [7])])).toEqual({
      kind: 'revoked'
    })
  })

  it('doesn’t open a task from a read kept after a passing failure', () => {
    const stale = { ...listed('team/app', 'octo', 3000, [7]), stale: 'GitHub didn’t answer.' }
    expect(linkedTaskPlace(ref, [stale])).toEqual({ kind: 'unconfirmed' })
  })
})

describe('revealHolds', () => {
  const reveal = {
    task: { repository: 'team/app', viewer: 'octo', number: 7 },
    terminalId: 'pty-1',
    generation: 1,
    afterRead: 0
  }

  it('holds only while the very link it was asked from stands', () => {
    expect(revealHolds(reveal, [link('team/app', 'octo', 7, 'pty-1')])).toBe(true)
    // Unlinked, or the pane ended or was restarted (a new terminal holds the task now).
    expect(revealHolds(reveal, [link('team/app', 'octo', 7, 'pty-2')])).toBe(false)
    // Moved to another task.
    expect(revealHolds(reveal, [link('team/app', 'octo', 8, 'pty-1')])).toBe(false)
    // Another workspace's terminals.
    expect(revealHolds(reveal, [{ ...link('team/app', 'octo', 7, 'pty-1'), generation: 2 }])).toBe(
      false
    )
  })
})
