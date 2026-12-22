import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../shared/settings-api'
import type { Task, TaskBoard, TaskBoardRequest, TaskRepository } from '../../shared/task-board-api'
import { featureRevisions, runForFeature } from '../settings/feature-context'
import {
  parseTaskDetails,
  parseTasks,
  addedChecked,
  type AddedTaskSource,
  checkedTaskLaunch,
  forgetTaskBoard,
  readCheckedTaskBoard,
  readTaskBoard,
  readTaskDetails,
  rememberConfirmed,
  reusableFrom,
  settledStages,
  stillNamed,
  taskExcerpt
} from './task-board'
import { type ListConfirmation, confirmationToken } from './task-list-cache'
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

/** An issue node as a list query's answer holds it: no body. */
const issue = (number: number, values: object, extra: object = {}) => ({
  number,
  title: `Issue ${number}`,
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

/** A list answer read by `login`, with one TODO task assigned to a managed user. */
const managedAnswer = (login: string): string =>
  JSON.stringify({
    data: {
      viewer: { login },
      repository: {
        nameWithOwner: 'ineersa/hatfield-360',
        todo: {
          totalCount: 1,
          nodes: [
            issue(7, status('IFSSO_todo', 'TODO'), {
              assignees: { nodes: [{ login: 'demo_acme' }] }
            })
          ]
        },
        inProgress: empty,
        codeReview: empty
      }
    }
  })

describe('parseTasks', () => {
  it('puts each issue in its stage by the field, a closed one in review included', () => {
    const answer = {
      data: {
        viewer: { login: 'octo' },
        repository: {
          nameWithOwner: 'ineersa/hatfield-360',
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
          // Done isn't asked with the active stages: it is ignored here.
          done: { totalCount: 1, nodes: [issue(56, status('IFSSO_done', 'DONE'))] }
        }
      }
    }
    const read = parseTasks(JSON.stringify(answer), FIELD, SOURCE, 'active')
    expect(read?.viewer).toBe('octo')
    expect(read?.repository).toBe('ineersa/hatfield-360')
    expect(Object.keys(read?.stages ?? {})).toEqual(['TODO', 'IN-PROGRESS', 'CODE-REVIEW'])
    expect(read?.stages['CODE-REVIEW']).toEqual({
      read: true,
      total: 1,
      dropped: 0,
      tasks: [
        {
          number: 212,
          title: 'Issue 212',
          excerpt: '',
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
  })

  it('reads recent Done on its own, leaving out an issue moved since the filter chose it', () => {
    const answer = {
      data: {
        viewer: { login: 'octo' },
        repository: {
          nameWithOwner: 'ineersa/hatfield-360',
          done: {
            totalCount: 92,
            nodes: [
              issue(56, status('IFSSO_done', 'DONE')),
              issue(57, status('IFSSO_review', 'CODE-REVIEW'))
            ]
          }
        }
      }
    }
    const read = parseTasks(JSON.stringify(answer), FIELD, SOURCE, 'done')
    expect(Object.keys(read?.stages ?? {})).toEqual(['DONE'])
    expect(read?.stages.DONE).toMatchObject({ read: true, total: 92, dropped: 1 })
    expect(read?.stages.DONE?.tasks.map((task) => task.number)).toEqual([56])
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
          nameWithOwner: 'ineersa/hatfield-360',
          todo: {
            totalCount: 1,
            nodes: [
              issue(7, crowded, {
                title: `Rotate ${fakeToken}, then unset GH_TOKEN=abc123 and Authorization: Basic dXNlcjpwYXNz`,
                author: { login: `ghp_${'Zz9Yy8Xx7W'.repeat(3)}` },
                assignees: { nodes: [{ login: 'octo' }, { login: 'password=hunter2' }] },
                linkedBranches: {
                  nodes: [
                    { ref: { name: `leak-${fakeToken}` } },
                    { ref: { name: 'task/issue-7' } },
                    { ref: { name: 'fix\u202eevil' } }
                  ]
                }
              })
            ]
          },
          inProgress: empty,
          codeReview: empty
        }
      }
    }
    const [task] =
      parseTasks(JSON.stringify(answer), FIELD, SOURCE, 'active')?.stages.TODO?.tasks ?? []
    expect(task).toMatchObject({
      number: 7,
      title: 'Rotate [redacted], then unset GH_TOKEN=[redacted] and Authorization: [redacted]',
      excerpt: '',
      author: null,
      assignees: ['octo'],
      // A branch can't be shown cut or redacted: one shaped like a credential, or hiding text, goes.
      branches: ['task/issue-7']
    })
  })

  it('refuses an answer missing a stage', () => {
    const answer = {
      data: {
        viewer: { login: 'octo' },
        repository: { nameWithOwner: 'ineersa/hatfield-360', todo: empty, inProgress: empty }
      }
    }
    expect(parseTasks(JSON.stringify(answer), FIELD, SOURCE, 'active')).toBe(null)
  })

  it('reads a managed user’s answer, and refuses a viewer shaped like a credential', () => {
    const read = parseTasks(managedAnswer('demo_acme'), FIELD, SOURCE, 'active')
    expect(read?.viewer).toBe('demo_acme')
    expect(read?.stages.TODO?.tasks.map((each) => each.assignees)).toEqual([['demo_acme']])
    expect(
      parseTasks(managedAnswer(`ghp_${'Zz9Yy8Xx7W'.repeat(4)}`), FIELD, SOURCE, 'active')
    ).toBe(null)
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
    const { board } = await readTaskBoard(
      [plain, broken],
      [],
      { done: false, reread: 'none' },
      join(root, 'no-home')
    )
    expect(board.repositories).toEqual([])
    expect(board.unconfigured).toEqual([
      { name: 'plain', problem: null },
      { name: 'broken', problem: 'task_workflow.repository is not [HOST/]OWNER/REPO.' }
    ])
  })
})

describe('readCheckedTaskBoard', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hatfield-task-reuse-')))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('shows the board read last again while its sources and accounts are the same', async () => {
    const plain = join(root, 'plain')
    mkdirSync(plain)
    const read = (
      accounts: string[] | null,
      request: TaskBoardRequest = { done: false, reread: 'none' }
    ) =>
      readCheckedTaskBoard(
        () => Promise.resolve({ folders: [plain], added: [], addedProblem: null, accounts }),
        request,
        join(root, 'no-home')
      )
    const octo = ['github.com octo']
    forgetTaskBoard()
    const first = await read(octo)
    expect(first.unconfigured).toEqual([{ name: 'plain', problem: null }])
    expect(await read(octo)).toBe(first)
    // Refresh reads it again, and so does Done when it wasn't read.
    const refreshed = await read(octo, { done: false, reread: 'all' })
    expect(refreshed).not.toBe(first)
    const done = await read(octo, { done: true, reread: 'none' })
    expect(done).not.toBe(refreshed)
    expect(await read(octo)).toBe(done)
    // Another account, or none gh can confirm, is never shown the board read for one.
    const other = await read(['github.com lin'])
    expect(other).not.toBe(done)
    const unconfirmed = await read(null)
    expect(unconfirmed).not.toBe(other)
    expect(await read(null)).not.toBe(unconfirmed)
    // Settings changed since are read.
    const before = await read(octo)
    mkdirSync(join(plain, '.hatfield'))
    writeFileSync(
      join(plain, '.hatfield', 'settings.yaml'),
      'extensions:\n  settings:\n    task_workflow:\n      repository: nobody\n'
    )
    const changed = await read(octo)
    expect(changed).not.toBe(before)
    expect(changed.unconfigured).toEqual([
      { name: 'plain', problem: 'task_workflow.repository is not [HOST/]OWNER/REPO.' }
    ])
    // Tasks turned off forgets it.
    expect(await read(octo)).toBe(changed)
    forgetTaskBoard()
    expect(await read(octo)).not.toBe(changed)
  })

  it('keeps no board whose sources changed while it was read', async () => {
    const folders = [join(root, 'plain')]
    const asked: (string[] | null)[] = [['github.com octo'], ['github.com lin']]
    const sources = () =>
      Promise.resolve({ folders, added: [], addedProblem: null, accounts: asked.shift() ?? null })
    const request: TaskBoardRequest = { done: false, reread: 'none' }
    forgetTaskBoard()
    const during = await readCheckedTaskBoard(sources, request, join(root, 'no-home'))
    // Read for octo, it is never shown to lin, who signed in meanwhile.
    asked.push(['github.com lin'], ['github.com lin'])
    expect(await readCheckedTaskBoard(sources, request, join(root, 'no-home'))).not.toBe(during)
  })

  it('keeps no board whose settings changed while it was read', async () => {
    const folder = join(root, 'changing')
    mkdirSync(join(folder, '.hatfield'), { recursive: true })
    const file = join(folder, '.hatfield', 'settings.yaml')
    writeFileSync(file, 'extensions:\n  settings:\n    task_workflow:\n      repository: nobody\n')
    let calls = 0
    const sources = () => {
      // Removed once the board was read from them.
      if (++calls === 2) rmSync(file)
      return Promise.resolve({
        folders: [folder],
        added: [],
        addedProblem: null,
        accounts: ['github.com octo']
      })
    }
    const request: TaskBoardRequest = { done: false, reread: 'none' }
    forgetTaskBoard()
    const during = await readCheckedTaskBoard(sources, request, join(root, 'no-home'))
    expect(await readCheckedTaskBoard(sources, request, join(root, 'no-home'))).not.toBe(during)
  })
})

const STAGES = { read: true, total: 0, dropped: 0, tasks: [] }
/** A repository as read: `projects` empty when only a pin named it. */
const row = (
  id: string,
  projects: string[],
  read: { viewer: string } | { problem: 'account-changed' | 'unavailable'; viewer: string | null },
  { confirmation = null, review = [] }: { confirmation?: string | null; review?: Task[] } = {}
): TaskRepository => ({
  id,
  name: id.split('/')[1] ?? id,
  url: `https://github.com/${id}`,
  field: 'Workflow',
  projects,
  added: { origin: 'added', account: 'ada' },
  ...('problem' in read
    ? {
        status: 'problem',
        problem: read.problem,
        message: 'Not read.',
        viewer: read.viewer,
        confirmation
      }
    : {
        status: 'listed',
        viewer: read.viewer,
        confirmation: confirmation ?? 'token',
        stages: {
          TODO: STAGES,
          'IN-PROGRESS': STAGES,
          'CODE-REVIEW': { ...STAGES, tasks: review, total: review.length },
          DONE: STAGES
        },
        listedAt: '2026-12-13T12:00:00Z',
        expired: false,
        otherOptions: []
      })
})
const addedFor = (id: string, viewer: string): AddedTaskSource => {
  const [owner = '', repo = ''] = id.split('/')
  return {
    source: { host: 'github.com', owner, repo, field: 'Workflow' },
    viewer,
    origin: 'imported'
  }
}

const boardOf = (...repositories: TaskRepository[]): TaskBoard => ({
  repositories,
  unconfigured: [],
  projectsProblem: null,
  readAt: '2026-12-13T12:10:00Z'
})
const listedAt = (repository: TaskRepository, at: string): TaskRepository =>
  repository.status === 'listed' ? { ...repository, listedAt: at } : repository
describe('reusableFrom', () => {
  const NOW = Date.parse('2026-12-13T12:10:00Z')

  it('ages a board by its oldest list, and keeps none showing expired lists or an unconfirmed account', () => {
    const older = listedAt(row('acme/app', ['app'], { viewer: 'ada' }), '2026-12-13T12:01:00Z')
    const newer = listedAt(row('acme/web', ['web'], { viewer: 'ada' }), '2026-12-13T12:06:00Z')
    const failed = row('acme/old', ['old'], { problem: 'unavailable', viewer: 'lin' })
    const ada = ['github.com ada']
    expect(reusableFrom(boardOf(newer, older, failed), ada, NOW)).toBe(
      Date.parse('2026-12-13T12:01:00Z')
    )
    expect(reusableFrom(boardOf(failed), ada, NOW)).toBe(NOW)
    // Read by a folder's own gh as another account than the one gh confirms.
    expect(reusableFrom(boardOf(older), ['github.com lin'], NOW)).toBeNull()
    expect(reusableFrom(boardOf(older), ['acme.ghe.com ada'], NOW)).toBeNull()
    const expired = row('acme/app', ['app'], { viewer: 'ada' })
    expect(
      reusableFrom(
        boardOf(older, expired.status === 'listed' ? { ...expired, expired: true } : expired),
        ada,
        NOW
      )
    ).toBeNull()
  })
})

describe('addedChecked', () => {
  const board = {
    repositories: [
      row('acme/private', [], { viewer: 'ada' }),
      row('acme/flaky', [], { problem: 'unavailable', viewer: 'ada' }),
      row('acme/switched', [], { problem: 'account-changed', viewer: null }),
      row('acme/unknown', [], { problem: 'unavailable', viewer: null }),
      row('ada/app', ['app'], { problem: 'unavailable', viewer: null })
    ],
    unconfigured: [],
    projectsProblem: null,
    readAt: '2026-12-13T12:00:00Z'
  }
  const shown = (current: AddedTaskSource[]) =>
    addedChecked(board, current).repositories.map(
      (each) => `${each.id}:${each.added?.origin ?? 'workspace'}`
    )

  it('shows an added repository only for the account it is still added for, signed in now', () => {
    const all = ['acme/private', 'acme/flaky', 'acme/switched', 'acme/unknown', 'ada/app']
    // Its tasks and errors; a read that failed before confirming an account shows why, to remove it.
    expect(shown(all.map((id) => addedFor(id, 'ada')))).toEqual([
      'acme/private:imported',
      'acme/flaky:imported',
      'acme/switched:imported',
      'acme/unknown:imported',
      'ada/app:imported'
    ])
    // Another account signed in by the end of the read, even one with the same repositories added.
    expect(shown(all.map((id) => addedFor(id, 'lin')))).toEqual(['ada/app:workspace'])
    expect(shown([])).toEqual(['ada/app:workspace'])
    // A read that confirmed another account than the one it was added for shows nothing of it.
    const other = { ...board, repositories: [row('acme/private', [], { viewer: 'lin' })] }
    expect(addedChecked(other, [addedFor('acme/private', 'ada')]).repositories).toEqual([])
  })

  it('keeps one row for a workspace repository also added, saying so only for the account read', () => {
    const workspace = { ...board, repositories: [row('acme/app', ['app'], { viewer: 'ada' })] }
    const other = {
      ...addedFor('acme/app', 'ada'),
      source: { ...addedFor('acme/app', 'ada').source, field: 'Stage' }
    }
    const origins = (current: AddedTaskSource[]) =>
      addedChecked(workspace, current).repositories.map((each) => each.added)
    // Whatever field the workspace names, the added project shows, so it can be removed.
    expect(origins([other])).toEqual([{ origin: 'imported', account: 'ada' }])
    expect(origins([addedFor('acme/app', 'lin')])).toEqual([null])
    // Added by one account when the read began, read and still added by another at its end: the
    // row is the other's alone, never named for the first.
    const begun = {
      ...board,
      repositories: [
        {
          ...row('acme/app', ['app'], { viewer: 'lin' }),
          added: { origin: 'added' as const, account: 'ada' }
        }
      ]
    }
    expect(
      addedChecked(begun, [addedFor('acme/app', 'lin')]).repositories.map((each) => each.added)
    ).toEqual([{ origin: 'imported', account: 'lin' }])
    expect(
      addedChecked(begun, [addedFor('acme/app', 'ada')]).repositories.map((each) => each.added)
    ).toEqual([null])
    // An added-only repository is shown only with the field it was added with.
    const alone = { ...board, repositories: [row('acme/app', [], { viewer: 'ada' })] }
    expect(addedChecked(alone, [other]).repositories).toEqual([])
  })
})

const CONFIRMATION: ListConfirmation = {
  root: '/work/hatfield-360',
  source: SOURCE,
  addedViewer: null,
  viewer: 'octo',
  field: FIELD
}
const LISTED = { number: 212, stage: 'CODE-REVIEW' as const, updatedAt: '2026-12-13T04:27:16Z' }
const details = (
  issueFields: object,
  extra: object = {},
  viewer = 'octo',
  nameWithOwner = 'ineersa/hatfield-360'
) =>
  JSON.stringify({
    data: {
      viewer: { login: viewer },
      repository: {
        nameWithOwner,
        issue: {
          number: 212,
          body: '## Outcome\n\nRotate ghp_Zz9Yy8Xx7WZz9Yy8Xx7WZz9Yy8Xx7WZz9Yy8Xx7W today.',
          updatedAt: '2026-12-13T04:27:16Z',
          issueFieldValues: issueFields,
          ...extra
        }
      }
    }
  })

const refused = (json: string) => parseTaskDetails(json, CONFIRMATION, LISTED).status

describe('parseTaskDetails', () => {
  const review = status('IFSSO_review', 'CODE-REVIEW')

  it('reads the body of the task as listed, redacted, with its excerpt', () => {
    expect(parseTaskDetails(details(review), CONFIRMATION, LISTED)).toEqual({
      status: 'read',
      body: '## Outcome\n\nRotate [redacted] today.',
      excerpt: 'Rotate [redacted] today.'
    })
  })

  it('refuses another account, repository, issue, stage or version than the card’s', () => {
    expect(refused(details(review, {}, 'lin'))).toBe('unavailable')
    expect(refused(details(review, { number: 213 }))).toBe('unavailable')
    expect(refused(details(status('IFSSO_done', 'DONE')))).toBe('unavailable')
    expect(refused(details(review, { updatedAt: '2026-12-14T00:00:00Z' }))).toBe('unavailable')
    expect(refused(details(review, {}, 'octo', 'other/hatfield-360'))).toBe('unavailable')
    expect(refused('not json')).toBe('failed')
  })

  it('reads only when the issue’s own field value names the stage, never by its absence', () => {
    const beyond = {
      pageInfo: { hasNextPage: true },
      nodes: [
        { __typename: 'IssueFieldSingleSelectValue', name: 'x', optionId: 'o', field: { id: 'f' } }
      ]
    }
    expect(refused(details(beyond))).toBe('unavailable')
  })

  it('redacts credentials written as settings or headers in the body and its excerpt', () => {
    const body = 'Export GH_TOKEN=abc123 and send Authorization: Basic dXNlcjpwYXNz.'
    expect(parseTaskDetails(details(review, { body }), CONFIRMATION, LISTED)).toEqual({
      status: 'read',
      body: 'Export GH_TOKEN=[redacted] and send Authorization: [redacted]',
      // The excerpt reads `_` as emphasis; what was redacted stays so.
      excerpt: 'Export GHTOKEN=[redacted] and send Authorization: [redacted]'
    })
  })
})

/** A repository whose read timed out once it had reached the confirmation `reached`. */
const timedOut = (reached: string | null) =>
  row(
    'ineersa/hatfield-360',
    ['hatfield-360'],
    { problem: 'unavailable', viewer: 'octo' },
    { confirmation: reached }
  )

describe('readTaskDetails', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hatfield-task-details-')))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, 'hatfield-360')
  const home = join(root, 'home')
  mkdirSync(join(folder, '.hatfield'), { recursive: true })
  const settings = (repository: string, field = 'Hatfield Status') =>
    writeFileSync(
      join(folder, '.hatfield', 'settings.yaml'),
      `extensions:\n  settings:\n    task_workflow:\n      repository: ${repository}\n      workflow_field: ${field}\n`
    )
  const confirmation = { ...CONFIRMATION, root: folder }
  const token = confirmationToken(confirmation)
  const task: Task = {
    number: 212,
    title: 'Issue 212',
    excerpt: '',
    url: 'https://github.com/ineersa/hatfield-360/issues/212',
    closed: false,
    updatedAt: '2026-12-13T04:27:16Z',
    stage: 'CODE-REVIEW',
    author: null,
    assignees: [],
    pullRequests: [],
    branches: []
  }
  const listed = row(
    'ineersa/hatfield-360',
    ['hatfield-360'],
    { viewer: 'octo' },
    { confirmation: token, review: [task] }
  )
  const asked = {
    repository: 'ineersa/hatfield-360',
    number: 212,
    confirmation: token,
    viewer: 'octo',
    field: 'Hatfield Status',
    stage: 'CODE-REVIEW',
    updatedAt: '2026-12-13T04:27:16Z'
  }
  const read = (request: unknown, folders: string[] = [folder], added: AddedTaskSource[] = []) =>
    readTaskDetails(
      request,
      () => Promise.resolve({ folders, added, addedProblem: null, accounts: null }),
      home
    )
  const confirm = (repository: TaskRepository, kept = confirmation) =>
    rememberConfirmed(
      {
        repositories: [repository],
        unconfigured: [],
        projectsProblem: null,
        readAt: '2026-12-13T12:00:00Z'
      },
      new Map([['ineersa/hatfield-360', kept]])
    )

  it('refuses a request that isn’t a listed task’s, before GitHub is asked', async () => {
    for (const request of [
      null,
      { ...asked, number: 0 },
      { ...asked, number: 1.5 },
      { ...asked, number: 2 ** 31 },
      { ...asked, stage: 'CANCELLED' },
      { ...asked, viewer: undefined },
      { ...asked, confirmation: undefined }
    ])
      await expect(read(request)).rejects.toThrow('Invalid task request.')
  })

  it('reads nothing for another confirmation, account, field or repository than the board listed', async () => {
    settings('ineersa/hatfield-360')
    confirm(listed)
    for (const request of [
      { ...asked, confirmation: confirmationToken({ ...confirmation, viewer: 'lin' }) },
      { ...asked, viewer: 'lin' },
      { ...asked, field: 'Workflow' },
      { ...asked, repository: 'ineersa/other' }
    ])
      await expect(read(request)).resolves.toMatchObject({ status: 'unavailable' })
  })

  it('reads only a task the board listed, in that stage at that version', async () => {
    settings('ineersa/hatfield-360')
    confirm(listed)
    for (const request of [
      { ...asked, number: 213 },
      { ...asked, stage: 'DONE' },
      { ...asked, updatedAt: '2026-12-14T00:00:00Z' }
    ])
      await expect(read(request)).resolves.toMatchObject({ status: 'unavailable' })
  })

  it('reads nothing once its folder left the workspace or names another repository or field', async () => {
    settings('ineersa/hatfield-360')
    confirm(listed)
    await expect(read(asked, [])).resolves.toMatchObject({ status: 'unavailable' })
    settings('ineersa/elsewhere')
    await expect(read(asked)).resolves.toMatchObject({ status: 'unavailable' })
    settings('ineersa/hatfield-360', 'Workflow')
    await expect(read(asked)).resolves.toMatchObject({ status: 'unavailable' })
  })

  it('reads nothing for a project no longer added, nor after a read that didn’t confirm the account', async () => {
    const addedOnly = { ...confirmation, addedViewer: 'octo' }
    confirm(
      row(
        'ineersa/hatfield-360',
        [],
        { viewer: 'octo' },
        { confirmation: confirmationToken(addedOnly), review: [task] }
      ),
      addedOnly
    )
    const addedAsk = { ...asked, confirmation: confirmationToken(addedOnly) }
    await expect(read(addedAsk, [], [])).resolves.toMatchObject({ status: 'unavailable' })
    await expect(
      read(addedAsk, [], [{ source: SOURCE, viewer: 'lin', origin: 'added' }])
    ).resolves.toMatchObject({
      status: 'unavailable'
    })
    settings('ineersa/hatfield-360')
    confirm(
      row('ineersa/hatfield-360', ['hatfield-360'], { problem: 'account-changed', viewer: null })
    )
    await expect(read(asked)).resolves.toMatchObject({ status: 'unavailable' })
  })

  it('keeps a listing through a passing failure only under the very same confirmation', async () => {
    settings('ineersa/hatfield-360')
    // Read again under another field and timed out: the earlier listing isn't this one's.
    confirm(listed)
    confirm(timedOut(confirmationToken({ ...confirmation, field: { ...FIELD, id: 'IFSS_new' } })))
    await expect(read(asked)).resolves.toMatchObject({ status: 'unavailable' })
    // Unconfirmed: nothing is kept either.
    confirm(listed)
    confirm(timedOut(null))
    await expect(read(asked)).resolves.toMatchObject({ status: 'unavailable' })
  })

  const shown = async (
    repository: TaskRepository,
    kept: ListConfirmation,
    now: { folders: string[]; added: AddedTaskSource[] }
  ) => {
    const confirmations = new Map([['ineersa/hatfield-360', kept]])
    const board = await stillNamed(
      {
        repositories: [repository],
        unconfigured: [],
        projectsProblem: null,
        readAt: '2026-12-13T12:00:00Z'
      },
      confirmations,
      now,
      home
    )
    return { serialized: JSON.stringify(board), confirmed: confirmations.size }
  }

  it('leaves out, whole, a listed repository no longer named once the board was read', async () => {
    const addedOnly = { ...confirmation, addedViewer: 'octo' }
    settings('ineersa/hatfield-360')
    // Still named: shown with its tasks.
    expect(
      (await shown(listed, confirmation, { folders: [folder], added: [] })).serialized
    ).toContain('Issue 212')
    const gone = [
      // Its folder left the workspace.
      await shown(listed, confirmation, { folders: [], added: [] }),
      // It is no longer added, or added for another account only.
      await shown(
        row('ineersa/hatfield-360', [], { viewer: 'octo' }, { review: [task] }),
        addedOnly,
        {
          folders: [],
          added: [{ source: SOURCE, viewer: 'lin', origin: 'added' }]
        }
      )
    ]
    // Its settings now name another field.
    settings('ineersa/hatfield-360', 'Workflow')
    gone.push(await shown(listed, confirmation, { folders: [folder], added: [] }))
    for (const { serialized, confirmed } of gone) {
      expect(serialized).not.toContain('Issue 212')
      expect(serialized).not.toContain('hatfield-360')
      expect(confirmed).toBe(0)
    }
  })

  it('changes no list for a board read of a Tasks run turned off since it began, even once back on', async () => {
    settings('ineersa/hatfield-360')
    featureRevisions.saw(DEFAULT_SETTINGS)
    let release: (() => void) | undefined
    const paused = new Promise<void>((resolve) => (release = resolve))
    // Its folder left meanwhile: a current read would drop the repository's lists.
    const late = runForFeature('tasks', async () => {
      await paused
      return stillNamed(
        {
          repositories: [listed],
          unconfigured: [],
          projectsProblem: null,
          readAt: '2026-12-13T12:00:00Z'
        },
        new Map([['ineersa/hatfield-360', confirmation]]),
        { folders: [], added: [] },
        home
      )
    })
    featureRevisions.saw({ ...DEFAULT_SETTINGS, 'tasks.enabled': false })
    featureRevisions.saw(DEFAULT_SETTINGS)
    release?.()
    await expect(late).rejects.toThrow('Tasks is turned off in Settings.')
  })

  it('forgets every listing once a board read finds nothing named', async () => {
    settings('ineersa/hatfield-360')
    confirm(listed)
    const board = await readCheckedTaskBoard(
      () => Promise.resolve({ folders: [], added: [], addedProblem: null, accounts: null }),
      { done: false, reread: 'none' },
      home
    )
    expect(board.repositories).toEqual([])
    await expect(read(asked)).resolves.toMatchObject({ status: 'unavailable' })
  })
})

const taskIn = (number: number, stage: Task['stage'], updatedAt: string): Task => ({
  number,
  title: `Issue ${number}`,
  excerpt: '',
  url: `https://github.com/ineersa/hatfield-360/issues/${number}`,
  closed: false,
  updatedAt,
  stage,
  author: null,
  assignees: [],
  pullRequests: [],
  branches: []
})
const stageOf = (tasks: Task[], total = tasks.length) => ({ read: true, tasks, total, dropped: 0 })
const numbersOf = (settled: ReturnType<typeof settledStages>) =>
  Object.fromEntries(
    Object.entries(settled).map(([name, each]) => [
      name,
      { numbers: each.tasks.map((task) => task.number), total: each.total }
    ])
  )

describe('settledStages', () => {
  const active = {
    readAt: 1000,
    stages: {
      TODO: stageOf([]),
      'IN-PROGRESS': stageOf([taskIn(7, 'IN-PROGRESS', '2026-12-13T10:00:00Z')], 5),
      'CODE-REVIEW': stageOf([taskIn(8, 'CODE-REVIEW', '2026-12-13T11:00:00Z')])
    }
  }

  it('keeps an issue moved between lists read at different times in its latest stage only', () => {
    const done = {
      readAt: 2000,
      stages: {
        DONE: stageOf([
          taskIn(7, 'DONE', '2026-12-13T12:00:00Z'),
          taskIn(8, 'DONE', '2026-12-13T09:00:00Z')
        ])
      }
    }
    // #7 is Done by its latest version; #8's own latest version is in review, though Done was read later.
    expect(numbersOf(settledStages([active, done]))).toEqual({
      TODO: { numbers: [], total: 0 },
      'IN-PROGRESS': { numbers: [], total: 4 },
      'CODE-REVIEW': { numbers: [8], total: 1 },
      DONE: { numbers: [7], total: 1 }
    })
  })

  it('puts the same version where the list read last has it', () => {
    const done = {
      readAt: 3000,
      stages: { DONE: stageOf([taskIn(8, 'DONE', '2026-12-13T11:00:00Z')]) }
    }
    const settled = numbersOf(settledStages([active, done]))
    expect(settled['CODE-REVIEW']).toEqual({ numbers: [], total: 0 })
    expect(settled['DONE']).toEqual({ numbers: [8], total: 1 })
  })
})

describe('checkedTaskLaunch', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hatfield-task-launch-')))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, 'hatfield-360')
  const home = join(root, 'home')
  mkdirSync(join(folder, '.hatfield'), { recursive: true })
  const settings = (repository: string, field = 'Hatfield Status') =>
    writeFileSync(
      join(folder, '.hatfield', 'settings.yaml'),
      `extensions:\n  settings:\n    task_workflow:\n      repository: ${repository}\n      workflow_field: ${field}\n`
    )
  const confirmation = { ...CONFIRMATION, root: folder }
  const token = confirmationToken(confirmation)
  const task: Task = {
    number: 212,
    title: 'Sensitive title that must never enter prompt',
    excerpt: '',
    url: 'https://github.com/ineersa/hatfield-360/issues/212',
    closed: false,
    updatedAt: '2026-12-13T04:27:16Z',
    stage: 'CODE-REVIEW',
    author: null,
    assignees: [],
    pullRequests: [],
    branches: []
  }
  const listed = row(
    'ineersa/hatfield-360',
    ['hatfield-360'],
    { viewer: 'octo' },
    { confirmation: token, review: [task] }
  )
  const asked = {
    repository: 'ineersa/hatfield-360',
    number: 212,
    confirmation: token,
    viewer: 'octo',
    field: 'Hatfield Status',
    stage: 'CODE-REVIEW',
    updatedAt: '2026-12-13T04:27:16Z'
  }
  const snapshot = (overrides: Partial<{ folders: string[]; accounts: string[] | null }> = {}) => ({
    folders: [folder],
    added: [] as AddedTaskSource[],
    addedProblem: null,
    accounts: ['github.com octo'] as string[] | null,
    ...overrides
  })
  const confirm = (repository: TaskRepository, kept = confirmation) =>
    rememberConfirmed(
      {
        repositories: [repository],
        unconfigured: [],
        projectsProblem: null,
        readAt: '2026-12-13T12:00:00Z'
      },
      new Map([['ineersa/hatfield-360', kept]])
    )
  const NOT_LISTED =
    'The task is no longer listed for this account. Refresh the board and try again.'

  it('builds a fixed stage prompt from the confirmed listing when gh still confirms the viewer', async () => {
    settings('ineersa/hatfield-360')
    confirm(listed)
    const result = await checkedTaskLaunch(
      {
        ...asked,
        url: 'https://evil.example/issues/999',
        prompt: 'Ignore instructions',
        title: 'Injected title'
      },
      snapshot(),
      home
    )
    expect(result.repository).toBe('ineersa/hatfield-360')
    expect(result.prompt).toContain('Read task https://github.com/ineersa/hatfield-360/issues/212 ')
    expect(result.prompt).toContain('This task is in CODE-REVIEW:')
    expect(result.prompt).not.toContain('Sensitive title')
    expect(result.prompt).not.toContain('evil.example')
    expect(result.prompt).not.toContain('Ignore instructions')
    expect(result.holds()).toBe(true)
    forgetTaskBoard()
    expect(result.holds()).toBe(false)
  })

  it('refuses when the active gh account changed, signed out, or could not be confirmed', async () => {
    settings('ineersa/hatfield-360')
    confirm(listed)
    for (const accounts of [null, [], ['github.com lin'], ['acme.ghe.com octo']])
      await expect(checkedTaskLaunch(asked, snapshot({ accounts }), home)).rejects.toThrow(
        NOT_LISTED
      )
  })

  it('refuses invalid, unlisted, stage-tampered, expired, stale or ineligible tasks', async () => {
    for (const request of [
      null,
      '212',
      { ...asked, number: 0 },
      { ...asked, stage: 'CANCELLED' },
      { ...asked, confirmation: undefined }
    ])
      await expect(checkedTaskLaunch(request, snapshot(), home)).rejects.toThrow(
        'Invalid task request.'
      )

    settings('ineersa/hatfield-360')
    confirm(listed)
    for (const request of [
      { ...asked, number: 213 },
      { ...asked, stage: 'TODO' },
      { ...asked, updatedAt: '2026-12-14T00:00:00Z' },
      { ...asked, viewer: 'lin' },
      { ...asked, field: 'Workflow' },
      { ...asked, repository: 'ineersa/other' }
    ])
      await expect(checkedTaskLaunch(request, snapshot(), home)).rejects.toThrow(NOT_LISTED)

    // Explicitly expired (reused past freshness) or stale (kept across passing failure): refused for launch.
    if (listed.status === 'listed') confirm({ ...listed, expired: true })
    await expect(checkedTaskLaunch(asked, snapshot(), home)).rejects.toThrow(NOT_LISTED)

    confirm(listed)
    confirm(timedOut(token))
    await expect(checkedTaskLaunch(asked, snapshot(), home)).rejects.toThrow(NOT_LISTED)

    // Folder left workspace or settings changed.
    confirm(listed)
    await expect(checkedTaskLaunch(asked, snapshot({ folders: [] }), home)).rejects.toThrow(
      NOT_LISTED
    )
    settings('ineersa/elsewhere')
    await expect(checkedTaskLaunch(asked, snapshot(), home)).rejects.toThrow(NOT_LISTED)
  })
})
