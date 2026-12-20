import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { GhRun } from '../git/review'
import { inaccessible, type TaskWorkflowSource } from './task-workflow'
import {
  confirmationBatches,
  ignoresFolder,
  onlyItsOwn,
  sharedAnswer,
  sharedFailure
} from './workflow-confirmations'

const source = (repo: string, host = 'github.com'): TaskWorkflowSource => ({
  host,
  owner: 'acme',
  repo,
  field: 'Workflow'
})

const located = (count: number, host: string, cwd: string, gh = '/usr/bin/gh') =>
  Array.from({ length: count }, (_unused, index) => ({
    source: source(`app-${index}`, host),
    gh,
    cwd
  }))

describe('confirmationBatches', () => {
  it('asks for at most ten repositories at once, and never shares a request between hosts, folders or gh', () => {
    const batches = confirmationBatches([
      ...located(12, 'github.com', '/home/ada'),
      ...located(2, 'acme.ghe.com', '/home/ada'),
      ...located(1, 'github.com', '/work/app', '/work/shims/gh'),
      ...located(1, 'github.com', '/work/api', '/work/shims/gh')
    ])
    expect(
      batches.map((batch) => [batch.length, batch[0]?.source.host, batch[0]?.cwd, batch[0]?.gh])
    ).toEqual([
      [10, 'github.com', '/home/ada', '/usr/bin/gh'],
      [2, 'github.com', '/home/ada', '/usr/bin/gh'],
      [2, 'acme.ghe.com', '/home/ada', '/usr/bin/gh'],
      [1, 'github.com', '/work/app', '/work/shims/gh'],
      [1, 'github.com', '/work/api', '/work/shims/gh']
    ])
    expect(batches[1]?.map((each) => each.source.repo)).toEqual(['app-10', 'app-11'])
  })
})

const OPTIONS = ['TODO', 'IN-PROGRESS', 'CODE-REVIEW', 'DONE', 'CANCELLED'].map((name, index) => ({
  id: `o${index}`,
  name
}))

const answered = (name: string, options = OPTIONS, hasNextPage = false) => ({
  nameWithOwner: name,
  viewerCanSeeIssueFields: true,
  issueFields: {
    pageInfo: { hasNextPage, endCursor: hasNextPage ? 'Y3Vyc29yOjEwMA==' : null },
    nodes: [{ __typename: 'IssueFieldSingleSelect', id: 'IFSS_1', name: 'Workflow', options }]
  }
})

const answer = (repositories: Record<string, unknown>, errors?: unknown[], login = 'ada') =>
  JSON.stringify({ data: { viewer: { login }, ...repositories }, ...(errors ? { errors } : {}) })

/** A `gh` run as gh ends it: with 1 for an answer that holds errors. */
const ran = (stdout: string, rest: Partial<GhRun> = {}): GhRun => ({
  exitCode: stdout.includes('"errors"') ? 1 : 0,
  stdout,
  stderr: '',
  timedOut: false,
  ...rest
})
const parts = (stdout: string, repos: string[]) =>
  sharedAnswer(
    ran(stdout),
    repos.map((repo) => source(repo))
  )?.parts

describe('sharedAnswer', () => {
  it('confirms each repository by its own name, access, field and options', () => {
    const confirmed = parts(
      answer(
        {
          r0: answered('Acme/App'),
          r1: answered('acme/renamed'),
          r2: { nameWithOwner: 'acme/hidden', viewerCanSeeIssueFields: false },
          r3: answered('acme/changed', OPTIONS.slice(1)),
          r4: null
        },
        [{ type: 'NOT_FOUND', path: ['r4'], message: 'Could not resolve to a Repository' }]
      ),
      ['app', 'moved', 'hidden', 'changed', 'gone']
    )
    expect(confirmed).toEqual([
      { field: { id: 'IFSS_1', name: 'Workflow', options: OPTIONS }, viewer: 'ada' },
      {
        problem: 'inaccessible',
        message: 'acme/moved answers under another name; update the configured repository.'
      },
      {
        problem: 'inaccessible',
        message: "The signed-in account can't see acme/hidden's issue fields."
      },
      { problem: 'unsupported-field', message: 'Workflow has no TODO option.' },
      {
        problem: 'inaccessible',
        message: "The signed-in account can't read the repository on github.com."
      }
    ])
  })

  it('leaves open only what a trusted answer doesn’t settle, never confirming a part of the fields', () => {
    const { viewerCanSeeIssueFields: _access, ...unsaid } = answered('acme/unsaid')
    const endless = answered('acme/endless', OPTIONS, true)
    const unknownCursor = (endCursor: unknown) => ({
      ...endless,
      issueFields: { ...endless.issueFields, pageInfo: { hasNextPage: true, endCursor } }
    })
    const many = answered('acme/oversized')
    const confirmed = parts(
      answer(
        {
          // More fields than the answer holds: another may share the workflow field's name.
          r0: answered('acme/many', OPTIONS, true),
          r1: answered('acme/failed'),
          r2: null,
          r3: unsaid,
          r4: unknownCursor(null),
          r5: unknownCursor('ghp_abcdefghijklmnopqrstuvwxyz0123456789'),
          r6: {
            ...many,
            issueFields: {
              ...many.issueFields,
              nodes: Array.from({ length: 101 }, () => many.issueFields.nodes[0])
            }
          },
          r7: answered('acme/denied'),
          r8: answered('acme/app')
        },
        [
          { path: ['r1', 'issueFields'], message: 'Something went wrong' },
          { type: 'FORBIDDEN', path: ['r7', 'issueFields'] }
        ]
      ),
      ['many', 'failed', 'missing', 'unsaid', 'endless', 'endless', 'oversized', 'denied', 'app']
    )
    expect(confirmed?.slice(0, 7)).toEqual([null, null, null, null, null, null, null])
    expect(confirmed?.[7]).toMatchObject({ problem: 'inaccessible' })
    expect(confirmed?.[8]).toMatchObject({ viewer: 'ada' })
  })

  it('takes nothing from an answer with an error of no one repository, whatever else it holds', () => {
    const repositories = { r0: answered('acme/app'), r1: null }
    const gone = { type: 'NOT_FOUND', path: ['r1'] }
    expect(parts(answer(repositories, [gone]), ['app', 'gone'])).toHaveLength(2)
    for (const error of [
      { message: 'Something went wrong' },
      { path: [], message: 'Something went wrong' },
      { path: ['viewer'] },
      { path: ['r2'] },
      { path: ['r1', -1] },
      { path: 'r1' },
      { type: 'RATE_LIMITED', path: ['r1'] },
      { type: 'INSUFFICIENT_SCOPES', path: ['r1'] },
      { path: ['r1'], message: 'API rate limit exceeded' },
      'failed'
    ])
      expect(parts(answer(repositories, [gone, error]), ['app', 'gone'])).toBeUndefined()
    // No account to trust, no data, or no repository said anything of.
    expect(parts(JSON.stringify({ data: repositories }), ['app', 'gone'])).toBeUndefined()
    expect(
      parts(answer(repositories, undefined, 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'), ['app'])
    ).toBeUndefined()
    expect(parts(JSON.stringify({ data: null, errors: [gone] }), ['app', 'gone'])).toBeUndefined()
    expect(parts(answer({ r0: null, r1: null }), ['app', 'gone'])).toBeUndefined()
    expect(parts('<html>', ['app', 'gone'])).toBeUndefined()
  })

  it('takes nothing from a run that failed, however sound its output looks', () => {
    const sound = answer({ r0: answered('acme/app'), r1: answered('acme/api') })
    const sources = [source('app'), source('api')]
    expect(sharedAnswer(ran(sound), sources)?.parts).toHaveLength(2)
    for (const rest of [
      { timedOut: true },
      { exitCode: null },
      { exitCode: 1 },
      { exitCode: 2 },
      { exitCode: 4 }
    ])
      expect(sharedAnswer(ran(sound, rest), sources)).toBeNull()
    const partial = answer({ r0: answered('acme/app'), r1: null }, [
      { type: 'NOT_FOUND', path: ['r1'] }
    ])
    expect(sharedAnswer(ran(partial, { exitCode: 0 }), sources)).toBeNull()
    expect(sharedAnswer(ran(partial, { stderr: 'gh: HTTP 502' }), sources)).toBeNull()
  })
})

const failed = (stderr: string, rest: Partial<GhRun> = {}) =>
  sharedFailure(ran('', { exitCode: 1, stderr, ...rest }), 'github.com')

describe('sharedFailure', () => {
  it('says why where gh says so itself', () => {
    expect(failed('', { exitCode: 4 })).toMatchObject({ problem: 'signed-out' })
    expect(failed('gh: Bad credentials (HTTP 401)')).toMatchObject({ problem: 'signed-out' })
    for (const stderr of [
      'gh: API rate limit exceeded',
      'gh: Too Many Requests (HTTP 429)',
      'gh: HTTP 502',
      'gh: HTTP 503',
      'dial tcp: lookup example.invalid: no such host',
      'could not resolve host: api.github.com'
    ])
      expect(failed(stderr)).toMatchObject({ problem: 'unavailable' })
    expect(failed('', { exitCode: 0, timedOut: true })).toMatchObject({ problem: 'unavailable' })
  })

  it('says one neutral thing for the rest, never one repository’s refusal', () => {
    const neutral = {
      problem: 'failed',
      message: 'GitHub didn’t confirm the repositories on github.com.'
    }
    const mixed = answer({ r0: answered('acme/app'), r1: null }, [
      { type: 'NOT_FOUND', path: ['r1'] },
      { message: 'Something went wrong' }
    ])
    expect(failed('gh: Something went wrong', { stdout: mixed })).toEqual(neutral)
    expect(failed('', { exitCode: 0, stdout: 'not an answer' })).toEqual(neutral)
    expect(failed('', { exitCode: null })).toEqual(neutral)
  })
})

describe('onlyItsOwn', () => {
  it('lets the others be read after a repository’s own refusal only', () => {
    expect(onlyItsOwn(inaccessible('github.com'))).toBe(true)
    expect(onlyItsOwn(failed('gh: HTTP 503'))).toBe(false)
    expect(onlyItsOwn(failed('gh: something else'))).toBe(false)
    expect(onlyItsOwn(failed('', { exitCode: 4 }))).toBe(false)
  })
})

describe('ignoresFolder', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hatfield-gh-kind-')))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const file = (folder: string, name: string, content: string): string => {
    mkdirSync(join(root, folder), { recursive: true })
    const path = join(root, folder, name)
    writeFileSync(path, content)
    return path
  }

  it('takes only the gh program itself, through links, for one that acts alike in every folder', async () => {
    const program = file('cellar', 'gh', '\x7fELF')
    const link = join(root, 'gh-link')
    symlinkSync(program, link)
    await expect(ignoresFolder(link)).resolves.toBe(true)
    // A wrapper script, a manager linked as gh and a manager's shim can each pick a gh by folder.
    await expect(ignoresFolder(file('wrapper', 'gh', '#!/bin/sh\n'))).resolves.toBe(false)
    const manager = join(root, 'gh')
    symlinkSync(file('manager', 'mise', '\x7fELF'), manager)
    await expect(ignoresFolder(manager)).resolves.toBe(false)
    await expect(ignoresFolder(file('shims', 'gh', '\x7fELF'))).resolves.toBe(false)
    await expect(ignoresFolder(join(root, 'missing', 'gh'))).resolves.toBe(false)
  })
})
