import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parseTasks, readTaskBoard, taskExcerpt } from './task-board'
import type { WorkflowField } from './task-workflow'

const SOURCE = {
  host: 'github.com',
  owner: 'ineersa',
  repo: 'hatfield-360',
  field: 'Hatfield Status'
}
const FIELD: WorkflowField = {
  id: 'IFSS_kgDOAvhW7w',
  name: 'Hatfield Status',
  options: [
    { id: 'IFSSO_todo', name: 'TODO' },
    { id: 'IFSSO_progress', name: 'IN-PROGRESS' },
    { id: 'IFSSO_review', name: 'CODE-REVIEW' },
    { id: 'IFSSO_done', name: 'DONE' }
  ]
}

const status = (optionId: string, name: string) => ({
  nodes: [
    {
      __typename: 'IssueFieldSingleSelectValue',
      name,
      optionId,
      field: { id: FIELD.id }
    }
  ]
})

/** An issue node as TASKS_QUERY's answer holds it. */
const issue = (number: number, values: object, extra: object = {}) => ({
  number,
  title: `Issue ${number}`,
  body: '## Outcome\n\nKeep the agent prefix.',
  state: 'OPEN',
  updatedAt: '2026-12-13T04:27:16Z',
  author: { login: 'ineersa' },
  assignees: { nodes: [] },
  issueFieldValues: values,
  closedByPullRequestsReferences: { nodes: [] },
  linkedBranches: { nodes: [] },
  ...extra
})

const empty = { totalCount: 0, nodes: [] }

describe('parseTasks', () => {
  it('puts each issue in its stage by the field, a closed one in review included', () => {
    const answer = {
      data: {
        viewer: { login: 'octo' },
        repository: {
          todo: empty,
          inProgress: { totalCount: 0, nodes: [] },
          codeReview: {
            totalCount: 1,
            nodes: [
              issue(212, status('IFSSO_review', 'CODE-REVIEW'), {
                state: 'CLOSED',
                assignees: { nodes: [{ login: 'octo' }] },
                closedByPullRequestsReferences: {
                  nodes: [
                    {
                      number: 220,
                      url: 'https://github.com/ineersa/hatfield-360/pull/220',
                      state: 'OPEN'
                    },
                    {
                      number: 9,
                      url: 'https://evil.example/ineersa/hatfield-360/pull/9',
                      state: 'OPEN'
                    }
                  ]
                },
                linkedBranches: { nodes: [{ ref: { name: 'task/issue-212' } }] }
              })
            ]
          },
          done: {
            totalCount: 92,
            nodes: [
              issue(56, status('IFSSO_done', 'DONE')),
              // Moved to review after the filter chose it: left for the next read.
              issue(57, status('IFSSO_review', 'CODE-REVIEW'))
            ]
          }
        }
      }
    }
    const read = parseTasks(JSON.stringify(answer), FIELD, SOURCE)
    expect(read?.viewer).toBe('octo')
    expect(read?.stages['CODE-REVIEW']).toEqual({
      total: 1,
      dropped: 0,
      tasks: [
        {
          number: 212,
          title: 'Issue 212',
          body: '## Outcome\n\nKeep the agent prefix.',
          excerpt: 'Keep the agent prefix.',
          url: 'https://github.com/ineersa/hatfield-360/issues/212',
          closed: true,
          updatedAt: '2026-12-13T04:27:16Z',
          stage: 'CODE-REVIEW',
          author: 'ineersa',
          assignees: ['octo'],
          pullRequests: [
            { number: 220, url: 'https://github.com/ineersa/hatfield-360/pull/220', state: 'OPEN' }
          ],
          branches: ['task/issue-212']
        }
      ]
    })
    expect(read?.stages.DONE).toMatchObject({ total: 92, dropped: 1 })
    expect(read?.stages.DONE.tasks.map((task) => task.number)).toEqual([56])
  })

  it('keeps an issue whose field value lies beyond the values read, and redacts secrets in what it shows', () => {
    const fakeToken = `ghp_${'Zz9Yy8Xx7W'.repeat(4)}`
    const crowded = {
      pageInfo: { hasNextPage: true },
      nodes: [
        {
          __typename: 'IssueFieldSingleSelectValue',
          name: 'x',
          optionId: 'o',
          field: { id: 'other' }
        }
      ]
    }
    const answer = {
      data: {
        viewer: { login: 'octo' },
        repository: {
          todo: {
            totalCount: 1,
            nodes: [
              issue(7, crowded, {
                title: `Rotate ${fakeToken}`,
                body: `Use https://bot:hunter2@github.com/o/r.git\n\nthen ${fakeToken}`,
                linkedBranches: { nodes: [{ ref: { name: `leak-${fakeToken}` } }] }
              })
            ]
          },
          inProgress: empty,
          codeReview: empty,
          done: empty
        }
      }
    }
    const [task] = parseTasks(JSON.stringify(answer), FIELD, SOURCE)?.stages.TODO.tasks ?? []
    expect(task).toMatchObject({
      number: 7,
      title: 'Rotate [redacted]',
      body: 'Use https://github.com/o/r.git\n\nthen [redacted]',
      excerpt: 'Use https://github.com/o/r.git',
      branches: ['leak-[redacted]']
    })
  })

  it('refuses an answer missing a stage', () => {
    const answer = {
      data: {
        viewer: { login: 'octo' },
        repository: { todo: empty, inProgress: empty, codeReview: empty }
      }
    }
    expect(parseTasks(JSON.stringify(answer), FIELD, SOURCE)).toBe(null)
  })
})

describe('taskExcerpt', () => {
  it('takes the first paragraph of prose, past headings and comments, as plain text', () => {
    const body = [
      '<!-- template: feature',
      'fill in below -->',
      '## Outcome',
      '',
      'Give **Tasks** its own [activity-bar](https://example.com) icon',
      'and a `resizable` side panel.',
      '',
      'Second paragraph.'
    ].join('\n')
    expect(taskExcerpt(body)).toBe(
      'Give Tasks its own activity-bar icon and a resizable side panel.'
    )
    expect(taskExcerpt('## Acceptance\n\n- [ ] Launch uses the profile.')).toBe(
      'Launch uses the profile.'
    )
    expect(taskExcerpt('```sh\npnpm verify\n```')).toBe('')
  })

  it('cuts a long paragraph at a word', () => {
    const excerpt = taskExcerpt(`${'word '.repeat(60)}end`)
    expect(excerpt).toBe(`${'word '.repeat(39)}word…`)
  })
})

describe('readTaskBoard', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hatfield-task-board-')))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('lists projects without a usable workflow without asking GitHub', async () => {
    const plain = join(root, 'plain')
    const broken = join(root, 'broken')
    mkdirSync(plain)
    mkdirSync(join(broken, '.hatfield'), { recursive: true })
    writeFileSync(
      join(broken, '.hatfield', 'settings.yaml'),
      'extensions:\n  settings:\n    task_workflow:\n      repository: nobody\n'
    )
    const board = await readTaskBoard([plain, broken], [], join(root, 'no-home'))
    expect(board.repositories).toEqual([])
    expect(board.unconfigured).toEqual([
      { name: 'plain', problem: null },
      { name: 'broken', problem: 'task_workflow.repository is not [HOST/]OWNER/REPO.' }
    ])
  })
})
