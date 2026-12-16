import { describe, expect, it } from 'vitest'
import type { Task, TaskRepository, WorkflowStage } from '../../../../shared/task-board-api'
import { stageTasks, visibleTasks } from './visible-tasks'

const task = (number: number, title: string, updatedAt: string, stage: WorkflowStage): Task => ({
  number,
  title,
  excerpt: '',
  url: `https://github.com/o/r/issues/${number}`,
  closed: false,
  updatedAt,
  stage,
  author: null,
  assignees: [],
  pullRequests: [],
  branches: []
})

const repository = (id: string, name: string, todo: Task[], done: Task[]): TaskRepository => ({
  id,
  name,
  url: `https://github.com/${id}`,
  field: 'Workflow',
  projects: [name],
  pinned: false,
  status: 'listed',
  viewer: 'octo',
  confirmation: 'c-octo',
  listedAt: '2026-12-13T12:00:00Z',
  expired: false,
  otherOptions: [],
  stages: {
    TODO: { read: true, tasks: todo, total: todo.length, dropped: 0 },
    'IN-PROGRESS': { read: true, tasks: [], total: 0, dropped: 0 },
    'CODE-REVIEW': { read: true, tasks: [], total: 0, dropped: 0 },
    DONE: { read: true, tasks: done, total: done.length, dropped: 0 }
  }
})

const app = repository(
  'acme/app',
  'app',
  [task(12, 'Fix login', '2026-12-10T10:00:00Z', 'TODO')],
  [task(3, 'Ship docs', '2026-12-01T10:00:00Z', 'DONE')]
)
const api = repository(
  'acme/api',
  'api',
  [
    task(12, 'Rate limits', '2026-12-12T10:00:00Z', 'TODO'),
    task(120, 'Pagination', '2026-12-11T10:00:00Z', 'TODO')
  ],
  []
)

const keys = (repositories: TaskRepository[], query: string, stage: WorkflowStage = 'TODO') =>
  stageTasks(
    visibleTasks(repositories, { scope: { kind: 'workspace' }, query, hideDone: false }),
    stage
  ).map((each) => each.key)

describe('visibleTasks', () => {
  it('orders a stage across repositories by last update, telling equal numbers apart', () => {
    expect(keys([app, api], '')).toEqual(['acme/api#12', 'acme/api#120', 'acme/app#12'])
  })

  it('matches a number, a title or a project name', () => {
    expect(keys([app, api], '#12')).toEqual(['acme/api#12', 'acme/api#120', 'acme/app#12'])
    expect(keys([app, api], 'rate')).toEqual(['acme/api#12'])
    expect(keys([app, api], 'APP')).toEqual(['acme/app#12'])
  })

  it('keeps to the scoped repository and leaves Done out when hidden', () => {
    const visible = visibleTasks([app, api], {
      scope: { kind: 'repository', id: 'acme/app' },
      query: '',
      hideDone: true
    })
    expect(visible.map((each) => [each.repository, [...each.stages.keys()]])).toEqual([
      ['acme/app', ['TODO', 'IN-PROGRESS', 'CODE-REVIEW']]
    ])
  })
})
