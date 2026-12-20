import { describe, expect, it } from 'vitest'
import type { Task, TaskRepository, TaskSourceProblem } from '../../../shared/task-board-api'
import type { WorkspaceFolder, WorkspaceView } from '../../../shared/workspace-api'
import type { ProjectWorktrees } from '../../../shared/worktree-api'
import {
  type BoardRepository,
  type DetailsState,
  detailsIdentity,
  followingRead,
  type ConfirmedContext,
  NO_CONTEXT,
  contextAnswered,
  contextKept,
  contextRead,
  contextWithout,
  keptDetails,
  selectionHolds,
  selectionOf,
  syncedRepositories,
  withReadExcerpts,
  taskScopeKey
} from './task-board-sync'

const base = {
  id: 'acme/app',
  name: 'app',
  url: 'https://github.com/acme/app',
  field: 'Workflow',
  projects: ['app'],
  added: null
}
const empty = { read: true, tasks: [], total: 0, dropped: 0 }
/** A repository listed by `viewer`, under a confirmation of its own unless `confirmation` says. */
const listed = (
  viewer: string,
  listedAt = '1970-01-01T00:00:02.000Z',
  confirmation = `c-${viewer}`
): TaskRepository => ({
  ...base,
  status: 'listed',
  viewer,
  confirmation,
  listedAt,
  expired: false,
  otherOptions: [],
  stages: { TODO: empty, 'IN-PROGRESS': empty, 'CODE-REVIEW': empty, DONE: { ...empty, total: 3 } }
})
const failed = (
  problem: TaskSourceProblem,
  viewer: string | null,
  confirmation = viewer === null ? null : `c-${viewer}`
): TaskRepository => ({
  ...base,
  status: 'problem',
  problem,
  message: 'gh did not answer within 30 s.',
  viewer,
  confirmation
})
const earlier: BoardRepository[] = [{ ...listed('alice'), readAt: 1000 }]

describe('syncedRepositories', () => {
  it('takes a read with the time its lists were read from GitHub, not the time it answered', () => {
    expect(syncedRepositories([listed('bob')], earlier)).toEqual([
      { ...listed('bob'), readAt: 2000 }
    ])
  })

  it('keeps the earlier tasks, marked stale and with their own time, after a passing failure of the same account', () => {
    expect(syncedRepositories([failed('unavailable', 'alice')], earlier)).toEqual([
      { ...listed('alice'), readAt: 1000, stale: 'gh did not answer within 30 s.' }
    ])
  })

  it('says whose added project a stale repository is as the failed read did', () => {
    const added = { origin: 'added', account: 'alice' } as const
    const before: BoardRepository[] = [{ ...listed('alice'), added, readAt: 1000 }]
    expect(syncedRepositories([failed('unavailable', 'alice')], before)).toMatchObject([
      { status: 'listed', added: null }
    ])
  })

  it('drops them when the account changed, couldn’t be confirmed, or the failure may be the account’s', () => {
    for (const next of [
      failed('unavailable', 'bob'),
      failed('unavailable', null),
      failed('failed', 'alice'),
      failed('signed-out', null),
      failed('account-changed', null),
      // Same account, but read under other settings or another field before it timed out.
      failed('unavailable', 'alice', 'c-alice-new-field'),
      failed('unavailable', 'alice', null)
    ])
      expect(syncedRepositories([next], earlier)).toEqual([{ ...next, readAt: null }])
  })
})

describe('followingRead', () => {
  const expired = { ...listed('ada'), expired: true }

  it('reads reused lists past their freshness again once, with Done as shown now', () => {
    expect(followingRead({ done: false, reread: 'none' }, [expired], false)).toEqual({
      done: false,
      reread: 'expired'
    })
    expect(followingRead({ done: true, reread: 'none' }, [listed('ada'), expired], false)).toEqual({
      done: false,
      reread: 'expired'
    })
    // Nothing expired, or the read was already Refresh or the background read: no further read.
    expect(followingRead({ done: false, reread: 'none' }, [listed('ada')], false)).toBe(null)
    expect(followingRead({ done: false, reread: 'expired' }, [expired], false)).toBe(null)
    expect(followingRead({ done: false, reread: 'all' }, [expired], false)).toBe(null)
  })

  it('reads Done shown while a read without it was under way, and only then', () => {
    const unread = listed('ada')
    if (unread.status !== 'listed') throw new Error('Not listed.')
    const withoutDone: TaskRepository = {
      ...unread,
      stages: { ...unread.stages, DONE: { ...empty, read: false } }
    }
    for (const reread of ['none', 'all', 'expired'] as const)
      expect(followingRead({ done: false, reread }, [withoutDone], true)).toEqual({
        done: true,
        reread: 'none'
      })
    expect(followingRead({ done: true, reread: 'none' }, [withoutDone], true)).toBe(null)
    expect(followingRead({ done: false, reread: 'none' }, [listed('ada')], true)).toBe(null)
    expect(
      followingRead({ done: false, reread: 'none' }, [failed('unavailable', 'ada')], true)
    ).toBe(null)
  })
})

const task = (number: number, updatedAt: string): Task => ({
  number,
  title: `Task ${number}`,
  excerpt: '',
  url: `https://github.com/acme/app/issues/${number}`,
  closed: false,
  updatedAt,
  stage: 'TODO',
  author: null,
  assignees: [],
  pullRequests: [],
  branches: []
})
const withTodo = (repository: TaskRepository, tasks: Task[]): BoardRepository =>
  repository.status === 'listed'
    ? {
        ...repository,
        readAt: 2000,
        stages: { ...repository.stages, TODO: { ...empty, tasks, total: tasks.length } }
      }
    : { ...repository, readAt: null }

/** The summary the first task of the first repository shows. */
const summary = (details: Record<string, DetailsState>, on: BoardRepository[]) => {
  const [first] = withReadExcerpts(on, details)
  return first?.status === 'listed' ? first.stages.TODO.tasks[0]?.excerpt : undefined
}

describe('details', () => {
  const v1 = task(7, '2026-12-13T10:00:00Z')
  const repository = withTodo(listed('ada'), [v1])
  const board = [repository]
  const identity = detailsIdentity(repository, v1) ?? ''
  const read: DetailsState = { status: 'read', body: 'Body.', excerpt: 'Body.' }

  it('are another read for another account, field, stage or version of the task', () => {
    const others = [
      detailsIdentity(withTodo(listed('lin'), [v1]), v1),
      detailsIdentity({ ...repository, field: 'Status' }, v1),
      detailsIdentity(repository, { ...v1, stage: 'DONE' }),
      detailsIdentity(repository, { ...v1, updatedAt: '2026-12-14T10:00:00Z' }),
      detailsIdentity({ ...repository, id: 'acme/other' }, v1),
      detailsIdentity(withTodo(listed('ada', undefined, 'c-ada-new-field'), [v1]), v1)
    ]
    expect(new Set([identity, ...others]).size).toBe(7)
    expect(detailsIdentity({ ...failed('unavailable', 'ada'), readAt: null }, v1)).toBe(null)
  })

  it('are kept only for tasks still listed as read; a failure stays for Try again', () => {
    const failure: DetailsState = { status: 'failed', message: 'gh couldn’t reach github.com.' }
    const refused: DetailsState = { status: 'unavailable', message: 'Refresh the board first.' }
    expect(keptDetails({ [identity]: read }, board)).toEqual({ [identity]: read })
    expect(keptDetails({ [identity]: { status: 'reading', request: 1 } }, board)).toEqual({
      [identity]: { status: 'reading', request: 1 }
    })
    // Kept, so it isn't read again by itself; one that asked for a board read goes once read.
    expect(keptDetails({ [identity]: failure }, board)).toEqual({ [identity]: failure })
    expect(keptDetails({ [identity]: refused }, board)).toEqual({})
    // Updated on GitHub, gone from the board, or listed for another account: let go.
    expect(
      keptDetails({ [identity]: read }, [
        withTodo(listed('ada'), [{ ...v1, updatedAt: '2026-12-14T10:00:00Z' }])
      ])
    ).toEqual({})
    expect(keptDetails({ [identity]: read }, [withTodo(listed('ada'), [])])).toEqual({})
    expect(keptDetails({ [identity]: read }, [withTodo(listed('lin'), [v1])])).toEqual({})
  })

  it('give their summary to the task they were read for, and to no other version of it', () => {
    expect(summary({ [identity]: read }, board)).toBe('Body.')
    expect(summary({ [identity]: { status: 'reading', request: 1 } }, board)).toBe('')
    expect(
      summary({ [identity]: read }, [
        withTodo(listed('ada'), [{ ...v1, updatedAt: '2026-12-14T10:00:00Z' }])
      ])
    ).toBe('')
  })
})

/** The repositories as the board holds them once read. */
const board = (...repositories: TaskRepository[]): BoardRepository[] =>
  repositories.map((repository) => ({ ...repository, readAt: 1000 }))

describe('board context', () => {
  const other = { ...listed('ada'), id: 'acme/other' }

  it('is kept while every listed repository stays under the same confirmation', () => {
    expect(contextKept(board(listed('ada')), board(listed('ada')))).toBe(true)
    // Another repository listed besides changes nothing of what was shown.
    expect(contextKept(board(listed('ada')), board(listed('ada'), other))).toBe(true)
    // A stale repository keeps the confirmation it was read under.
    const stale = syncedRepositories([failed('unavailable', 'ada')], board(listed('ada')))
    expect(contextKept(board(listed('ada')), stale)).toBe(true)
  })

  it('is lost when a repository is read under another account, field or settings, or not at all', () => {
    for (const after of [
      board(listed('lin')),
      board(listed('ada', undefined, 'c-ada-new-field')),
      board(failed('account-changed', null)),
      board(failed('unavailable', 'ada', 'c-ada-new-field')),
      board()
    ])
      expect(contextKept(board(listed('ada'), other), after)).toBe(false)
  })

  it('keeps a selection only while its repository is listed under the confirmation it was opened under', () => {
    const selection = selectionOf(board(listed('ada'))[0], 'acme/app#7')
    expect(selection).toEqual({ key: 'acme/app#7', repository: 'acme/app', confirmation: 'c-ada' })
    if (selection === null) throw new Error('Not selected.')
    expect(selectionHolds(selection, board(listed('ada')))).toBe(true)
    // Listed for another account, under other settings, failed, or gone: it doesn't follow the task.
    expect(selectionHolds(selection, board(listed('lin')))).toBe(false)
    expect(selectionHolds(selection, board(listed('ada', undefined, 'c-ada-2')))).toBe(false)
    expect(selectionHolds(selection, board(failed('signed-out', null)))).toBe(false)
    expect(selectionHolds(selection, board())).toBe(false)
    // Nothing is selected in a repository that isn't listed.
    expect(selectionOf(board(failed('unavailable', null))[0], 'acme/app#7')).toBe(null)
    expect(selectionOf(undefined, 'acme/app#7')).toBe(null)
  })
})

/** The context after each read; null once one shows it to be another. */
const contextOf = (...reads: BoardRepository[][]) =>
  reads.reduce<ConfirmedContext | null>(
    (context, read) => (context === null ? null : contextRead(context, read)),
    NO_CONTEXT
  )

/** A workspace folder's repository, read as `viewer` by the `gh` that folder finds. */
const inFolder = (viewer: string): BoardRepository => ({
  ...listed(viewer),
  id: 'acme/api',
  readAt: 1
})

describe('contextRead and contextAnswered', () => {
  const other: BoardRepository = { ...listed('ada'), id: 'acme/api', readAt: 1 }
  const ada = { host: 'github.com', login: 'ada' }
  const lin = { host: 'github.com', login: 'lin' }
  it('is another once a read shows so, never for a passing failure that confirmed nothing', () => {
    const before = board(listed('ada'), other)
    expect(contextOf(before, before)).not.toBeNull()
    expect(contextOf(before, board(failed('unavailable', null), other))).not.toBeNull()
    for (const read of [
      board(listed('lin'), other),
      board(failed('unavailable', 'lin'), other),
      board(failed('account-changed', null), other),
      board(failed('signed-out', null), other),
      board(other)
    ])
      expect(contextOf(before, read)).toBeNull()
  })

  it('tells another account after a passing failure apart from the one before it', () => {
    const gap = board(failed('unavailable', null))
    expect(contextOf(board(listed('ada')), gap, gap, board(listed('lin')))).toBeNull()
    expect(contextOf(board(listed('ada')), gap, gap, board(listed('ada')))).not.toBeNull()
  })

  it('expects a removed repository to be gone, and keeps the others', () => {
    const context = contextOf(board(listed('ada'), other))
    if (context === null) throw new Error('No context.')
    expect(contextRead(contextWithout(context, 'acme/app'), [other])).not.toBeNull()
    expect(contextRead(contextWithout(context, 'acme/app'), [])).toBeNull()
  })

  it('binds each host to the account that answered, with an empty board too', () => {
    const listedFor = contextAnswered(NO_CONTEXT, [ada, { host: 'acme.ghe.com', login: 'lin' }])
    if (listedFor === null) throw new Error('No context.')
    expect(contextAnswered(listedFor, [ada])).not.toBeNull()
    expect(contextAnswered(listedFor, [lin])).toBeNull()
    // No account confirmed any more.
    expect(contextAnswered(listedFor, [{ host: 'github.com', login: null }])).toBeNull()
    // A host that answered for nobody before says nothing of another.
    expect(contextAnswered(listedFor, [{ host: 'b.ghe.com', login: null }])).not.toBeNull()
    expect(contextRead(listedFor, board(listed('ada')))).not.toBeNull()
    expect(contextRead(listedFor, board(failed('unavailable', null)))).not.toBeNull()
    expect(contextRead(listedFor, board(listed('lin')))).toBeNull()
    expect(contextRead(listedFor, board(failed('signed-out', null)))).toBeNull()
    const tenant = { ...listed('ada'), id: 'acme.ghe.com/acme/app', readAt: 1 }
    expect(contextRead(listedFor, [tenant])).toBeNull()
    expect(contextRead(listedFor, [{ ...tenant, ...listed('lin'), id: tenant.id }])).not.toBeNull()
  })

  const addedFor = (account: string, repository: TaskRepository = listed(account)) => ({
    ...repository,
    added: { origin: 'added' as const, account }
  })

  it('binds a host to the account of its added projects, whichever answers first', () => {
    const adas = board(addedFor('ada'))
    const context = contextOf(adas)
    if (context === null) throw new Error('No context.')
    expect(contextAnswered(context, [lin])).toBeNull()
    expect(contextAnswered(context, [{ host: 'github.com', login: null }])).toBeNull()
    expect(contextAnswered(context, [{ host: 'acme.ghe.com', login: 'lin' }])).not.toBeNull()
    const answered = contextAnswered(context, [ada])
    if (answered === null) throw new Error('No context.')
    expect(contextRead(answered, adas)).not.toBeNull()
    // Asked for first, then the board; also for a repository the board listed before.
    const lins = contextAnswered(NO_CONTEXT, [lin])
    if (lins === null) throw new Error('No context.')
    expect(contextRead(lins, adas)).toBeNull()
    expect(contextRead({ ...context, accounts: lins.accounts }, adas)).toBeNull()
    // Begun anew from the same read, it holds: one conflict isn't found again and again.
    expect(contextOf(adas, adas)).not.toBeNull()
  })

  it('holds the added projects’ account through a passing failure', () => {
    const gap = board(addedFor('ada', failed('unavailable', null)))
    const context = contextOf(gap, board(addedFor('ada')), gap)
    if (context === null) throw new Error('No context.')
    expect(contextAnswered(context, [ada])).not.toBeNull()
    expect(contextAnswered(context, [lin])).toBeNull()
  })

  it('never takes the account a workspace folder’s own gh reads as for the host’s', () => {
    // Nothing added: either account may answer Add project.
    const unbound = contextOf([inFolder('lin')])
    if (unbound === null) throw new Error('No context.')
    const answered = contextAnswered(unbound, [ada])
    if (answered === null) throw new Error('No context.')
    expect(contextRead(answered, [inFolder('lin')])).not.toBeNull()
    // Beside an added project, newly read or signed out, it says nothing of the host's account.
    const adas = board(addedFor('ada'))
    const signedOut = { ...failed('signed-out', null), id: 'acme/api', readAt: null }
    expect(contextOf(adas, [...adas, inFolder('lin')], [...adas, inFolder('lin')])).not.toBeNull()
    expect(contextOf(adas, [...adas, signedOut], [...adas, signedOut])).not.toBeNull()
  })
})

const folder = (path: string, extra: Partial<WorkspaceFolder> = {}): WorkspaceFolder => ({
  path,
  name: path.slice(1),
  kind: 'project',
  multiRepo: false,
  missing: false,
  excluded: [],
  ...extra
})
const workspace = (folders: WorkspaceFolder[]): WorkspaceView => ({
  name: 'Default Workspace',
  file: null,
  folders,
  terminalGeneration: 0,
  problem: null,
  notice: null,
  recent: []
})
const tree = (path: string, branch: string) => ({
  path,
  name: path.slice(1),
  branch,
  head: 'abc',
  project: true,
  locked: false,
  prunable: false
})

describe('taskScopeKey', () => {
  const app: ProjectWorktrees = { folder: '/app', status: 'git', worktrees: [tree('/app', 'main')] }

  it('waits until git has looked at every project', () => {
    expect(taskScopeKey(workspace([folder('/app'), folder('/new')]), { '/app': app })).toBe(null)
  })

  it('changes with the projects and the repositories found in them, not with a branch switch', () => {
    const key = taskScopeKey(workspace([folder('/app')]), { '/app': app })
    const switched = { ...app, worktrees: [tree('/app', 'feature')] }
    expect(taskScopeKey(workspace([folder('/app')]), { '/app': switched })).toBe(key)
    const apps: ProjectWorktrees = { folder: '/apps', status: 'not-git' }
    const marked: ProjectWorktrees = {
      ...apps,
      repositories: [{ folder: '/apps/api', status: 'git', worktrees: [tree('/apps/api', 'main')] }]
    }
    const before = taskScopeKey(workspace([folder('/apps')]), { '/apps': apps })
    expect(
      taskScopeKey(workspace([folder('/apps', { multiRepo: true })]), { '/apps': marked })
    ).not.toBe(before)
    // A folder that is no longer a project, or is gone, leaves the scope.
    expect(
      taskScopeKey(workspace([folder('/app', { kind: 'folder' }), folder('/apps')]), {
        '/apps': apps
      })
    ).toBe(before)
    expect(
      taskScopeKey(workspace([folder('/app', { missing: true }), folder('/apps')]), {
        '/apps': apps
      })
    ).toBe(before)
  })
})
