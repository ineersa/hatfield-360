import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { TaskRepository } from '../../shared/task-board-api'
import type { HistoryAnswer } from '../../shared/task-history-api'
import { rememberConfirmed } from './task-board'
import { historyGitHub, parseHistoryPage } from './task-history-github'
import { historySessions } from './task-history-session'
import { type ListConfirmation, confirmationToken } from './task-list-cache'
import type { WorkflowField } from './task-workflow'

const SOURCE = { host: 'github.com', owner: 'ineersa', repo: 'hatfield-360', field: 'Workflow' }
const FIELD: WorkflowField = {
  id: 'IFSS_kgDOAvhW7w',
  name: 'Workflow',
  options: [
    { id: 'IFSSO_todo', name: 'TODO' },
    { id: 'IFSSO_progress', name: 'IN-PROGRESS' },
    { id: 'IFSSO_review', name: 'CODE-REVIEW' },
    { id: 'IFSSO_done', name: 'DONE' }
  ]
}
const CONFIRMATION: ListConfirmation = {
  root: '/work/hatfield-360',
  source: SOURCE,
  addedViewer: null,
  viewer: 'octo',
  field: FIELD
}

const issue = (number: number, optionId: string, name: string) => ({
  number,
  title: `Issue ${number}`,
  state: 'CLOSED',
  updatedAt: '2026-12-13T04:27:16Z',
  author: { login: 'octo' },
  assignees: { nodes: [] },
  issueFieldValues: {
    pageInfo: { hasNextPage: false },
    nodes: [{ name, optionId, field: { id: FIELD.id } }]
  },
  closedByPullRequestsReferences: { nodes: [] },
  linkedBranches: { nodes: [] }
})

const page = (
  overrides: { viewer?: string; name?: string; endCursor?: unknown } = {},
  nodes: unknown[] = [issue(212, 'IFSSO_done', 'DONE'), issue(213, 'IFSSO_todo', 'TODO')]
) =>
  JSON.stringify({
    data: {
      viewer: { login: overrides.viewer ?? 'octo' },
      repository: {
        nameWithOwner: overrides.name ?? 'ineersa/hatfield-360',
        issues: {
          totalCount: 120,
          pageInfo: {
            hasNextPage: true,
            endCursor: 'endCursor' in overrides ? overrides.endCursor : 'Y3Vyc29yOjUw'
          },
          nodes
        }
      }
    }
  })

describe('parseHistoryPage', () => {
  it('keeps the issues still DONE and counts the others read but left out', () => {
    const read = parseHistoryPage(page(), CONFIRMATION)
    expect(read).toMatchObject({
      nodes: 2,
      total: 120,
      hasNextPage: true,
      endCursor: 'Y3Vyc29yOjUw',
      // Read through the issue left out too.
      oldest: Date.parse('2026-12-13T04:27:16Z')
    })
    expect(
      read !== 'reset' && 'tasks' in read ? read.tasks.map((task) => task.number) : []
    ).toEqual([212])
  })

  it('starts History over when another account or repository answered', () => {
    expect(parseHistoryPage(page({ viewer: 'lin' }), CONFIRMATION)).toBe('reset')
    expect(parseHistoryPage(page({ name: 'ineersa/renamed' }), CONFIRMATION)).toBe('reset')
  })

  it('refuses a cursor that isn’t one GitHub gives, rather than pass it back to gh', () => {
    for (const endCursor of ['--hostname=evil.example', 'a b', 7, ''])
      expect(parseHistoryPage(page({ endCursor }), CONFIRMATION)).toMatchObject({
        problem: 'failed'
      })
  })
})

describe('History through the board’s confirmed listings', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hatfield-task-history-')))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, 'hatfield-360')
  const home = join(root, 'home')
  mkdirSync(join(folder, '.hatfield'), { recursive: true })
  mkdirSync(home)
  const settings = (repository: string) =>
    writeFileSync(
      join(folder, '.hatfield', 'settings.yaml'),
      `extensions:\n  settings:\n    task_workflow:\n      repository: ${repository}\n      workflow_field: Workflow\n`
    )
  const confirmation = { ...CONFIRMATION, root: folder }
  const token = confirmationToken(confirmation)
  const STAGES = { read: true, total: 0, dropped: 0, tasks: [] }
  const listed: TaskRepository = {
    id: 'ineersa/hatfield-360',
    name: 'hatfield-360',
    url: 'https://github.com/ineersa/hatfield-360',
    field: 'Workflow',
    projects: ['hatfield-360'],
    added: null,
    status: 'listed',
    viewer: 'octo',
    confirmation: token,
    stages: { TODO: STAGES, 'IN-PROGRESS': STAGES, 'CODE-REVIEW': STAGES, DONE: STAGES },
    listedAt: '2026-12-13T12:00:00Z',
    expired: false,
    otherOptions: []
  }
  const confirm = () =>
    rememberConfirmed(
      {
        repositories: [listed],
        unconfigured: [],
        projectsProblem: null,
        readAt: '2026-12-13T12:00:00Z'
      },
      new Map([['ineersa/hatfield-360', confirmation]])
    )
  let folders = [folder]
  const github = historyGitHub(
    () => Promise.resolve({ folders, added: [], addedProblem: null, accounts: null }),
    home
  )
  const listing = { id: 'ineersa/hatfield-360', confirmation: token }

  it('reads only a repository listed under the very confirmation the renderer shows', async () => {
    settings('ineersa/hatfield-360')
    folders = [folder]
    confirm()
    await expect(github.inScope({ kind: 'workspace' }, [listing])).resolves.toEqual([
      {
        repository: 'ineersa/hatfield-360',
        name: 'hatfield-360',
        projects: ['hatfield-360'],
        viewer: 'octo',
        field: 'Workflow',
        confirmation: token
      }
    ])
    // Another scope leaves it out; a confirmation main doesn't hold refuses History whole.
    await expect(
      github.inScope({ kind: 'repository', id: 'acme/app' }, [listing])
    ).resolves.toEqual([])
    const other = confirmationToken({ ...confirmation, viewer: 'lin' })
    await expect(
      github.inScope({ kind: 'all' }, [{ ...listing, confirmation: other }])
    ).resolves.toBeNull()
    await expect(
      github.inScope({ kind: 'all' }, [{ id: 'acme/app', confirmation: token }])
    ).resolves.toBeNull()
  })

  it('reads nothing once its folder left the workspace or its settings name another repository', async () => {
    settings('ineersa/hatfield-360')
    confirm()
    folders = []
    await expect(github.inScope({ kind: 'all' }, [listing])).resolves.toBeNull()
    folders = [folder]
    settings('ineersa/elsewhere')
    await expect(github.inScope({ kind: 'all' }, [listing])).resolves.toBeNull()
  })

  it('reads no further page once its folder left the workspace or its settings changed', async () => {
    settings('ineersa/hatfield-360')
    folders = [folder]
    confirm()
    const [source] = (await github.inScope({ kind: 'all' }, [listing])) ?? []
    if (source === undefined) throw new Error('The listed repository wasn’t in scope.')
    // Refused before gh is looked for: no page is read for a source no longer named.
    folders = []
    await expect(github.readRound([{ source, cursor: 'Y3Vyc29yOjUw' }])).resolves.toEqual(['reset'])
    folders = [folder]
    settings('ineersa/elsewhere')
    await expect(github.readRound([{ source, cursor: 'Y3Vyc29yOjUw' }])).resolves.toEqual(['reset'])
  })

  it('answers only the window’s current session, and reads no body for a row it never showed', async () => {
    settings('ineersa/hatfield-360')
    folders = [folder]
    confirm()
    const sessions = historySessions(github)
    const open = async (owner: number): Promise<Extract<HistoryAnswer, { status: 'read' }>> => {
      const answer = await sessions.read(owner, {
        kind: 'open',
        scope: { kind: 'all' },
        repositories: []
      })
      if (answer.status !== 'read') throw new Error(`History didn’t open: ${answer.status}`)
      return answer
    }
    const first = await open(1)
    expect(first.streams).toEqual([])
    const second = await open(1)
    const shown = { repository: 'ineersa/hatfield-360', number: 212, updatedAt: listed.listedAt }
    // A superseded session reads nothing more, and a row never shown has no body to read.
    await expect(
      sessions.read(1, { kind: 'older', session: first.session, query: '' })
    ).resolves.toEqual({ status: 'stale' })
    await expect(sessions.details(1, { ...shown, session: second.session })).resolves.toMatchObject(
      { status: 'unavailable' }
    )
    // Another window's session is not this one's.
    await expect(
      sessions.read(2, { kind: 'older', session: second.session, query: '' })
    ).resolves.toEqual({ status: 'stale' })
    sessions.close(1)
    await expect(
      sessions.read(1, { kind: 'older', session: second.session, query: '' })
    ).resolves.toEqual({ status: 'stale' })
    // Opened for a confirmation the board no longer shows, History starts over with nothing.
    await expect(
      sessions.read(1, {
        kind: 'open',
        scope: { kind: 'all' },
        repositories: [
          { ...listing, confirmation: confirmationToken({ ...confirmation, viewer: 'lin' }) }
        ]
      })
    ).resolves.toMatchObject({ status: 'reset' })
  })
})
