import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { TaskWorkflowSource } from './task-workflow'
import {
  confirmationBatches,
  ignoresFolder,
  parseConfirmations,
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

describe('parseConfirmations', () => {
  it('confirms each repository by its own name, access, field and options', () => {
    const confirmed = parseConfirmations(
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
      [source('app'), source('moved'), source('hidden'), source('changed'), source('gone')]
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

  it('leaves what it doesn’t settle to a read of its own, never taking a part of it as confirmed', () => {
    const confirmed = parseConfirmations(
      answer(
        {
          // More fields than the answer holds: another may share the workflow field's name.
          r0: answered('acme/many', OPTIONS, true),
          r1: answered('acme/failed'),
          r2: null,
          r3: answered('acme/denied'),
          r4: answered('acme/app')
        },
        [
          { path: ['r1', 'issueFields'], message: 'Something went wrong' },
          { type: 'FORBIDDEN', path: ['r3', 'issueFields'] }
        ]
      ),
      ['many', 'failed', 'missing', 'denied', 'app'].map((repo) => source(repo))
    )
    expect(confirmed?.slice(0, 3)).toEqual([null, null, null])
    expect(confirmed?.[3]).toMatchObject({ problem: 'inaccessible' })
    expect(confirmed?.[4]).toMatchObject({ viewer: 'ada' })
  })

  it('confirms nothing from an answer without a viewer to trust, or with an error of no repository', () => {
    const repositories = { r0: answered('acme/app') }
    const sources = [source('app')]
    expect(parseConfirmations(answer(repositories), sources)).toHaveLength(1)
    expect(parseConfirmations('gh: HTTP 502', sources)).toBeNull()
    expect(parseConfirmations(JSON.stringify({ data: repositories }), sources)).toBeNull()
    expect(
      parseConfirmations(
        answer(repositories, undefined, 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'),
        sources
      )
    ).toBeNull()
    expect(parseConfirmations(answer(repositories, [{ type: 'RATE_LIMITED' }]), sources)).toBeNull()
  })
})

const failed = (stderr: string, rest = {}) =>
  sharedFailure({ exitCode: 1, stdout: '', stderr, timedOut: false, ...rest }, 'github.com')

describe('sharedFailure', () => {
  it('fails every repository only for what is no one’s: sign-in, rate limit, no answer', () => {
    expect(failed('', { exitCode: 4 })).toMatchObject({ problem: 'signed-out' })
    expect(failed('API rate limit exceeded')).toMatchObject({ problem: 'unavailable' })
    expect(failed('could not resolve host: api.github.com')).toMatchObject({
      problem: 'unavailable'
    })
    expect(failed('', { exitCode: null, timedOut: true })).toMatchObject({ problem: 'unavailable' })
  })

  it('never lays one repository’s failure or refusal on the others', () => {
    expect(failed('gh: HTTP 502')).toBeNull()
    expect(failed('gh: Something went wrong while executing your query.')).toBeNull()
    const mixed = answer({ r0: answered('acme/app'), r1: null }, [
      { type: 'NOT_FOUND', path: ['r1'] },
      { message: 'Something went wrong' }
    ])
    expect(parseConfirmations(mixed, [source('app'), source('gone')])).toBeNull()
    expect(failed('', { stdout: mixed })).toBeNull()
    expect(failed('', { exitCode: 0, stdout: 'not an answer' })).toBeNull()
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
