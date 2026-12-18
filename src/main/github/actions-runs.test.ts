import { describe, expect, it } from 'vitest'
import { jobsPage, pageListed, type Paging, runsPage } from './actions-runs'

const IDENTITY = { id: 1296269, repository: 'Ada/Tool' }
const SHA = 'acb5820ced9479c074f688cc328bf03f341a511d'

/** A workflow run as `GET /repos/{owner}/{repo}/actions/runs` lists it; every value is made up. */
function run(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 30433642,
    name: 'Build',
    node_id: 'MDEyOldvcmtmbG93IFJ1bjI2OTI4OQ==',
    head_branch: 'main',
    head_sha: SHA,
    path: '.github/workflows/build.yml',
    display_title: 'Update README.md',
    run_number: 562,
    event: 'push',
    status: 'completed',
    conclusion: 'failure',
    workflow_id: 159038,
    run_attempt: 1,
    html_url: 'https://github.com/Ada/Tool/actions/runs/30433642',
    created_at: '2026-12-10T09:00:00Z',
    updated_at: '2026-12-10T09:05:00Z',
    run_started_at: '2026-12-10T09:00:00Z',
    repository: { id: 1296269, full_name: 'ada/tool', private: false },
    head_repository: { id: 1296269, full_name: 'ada/tool' },
    ...fields
  }
}

const page = (runs: unknown[], total = runs.length): string =>
  JSON.stringify({ total_count: total, workflow_runs: runs })

describe('runsPage', () => {
  it('lists scheduled, tag and rerun runs with their attempt link built from the ids read', () => {
    const answer = runsPage(
      page(
        [
          run({ event: 'schedule', status: 'in_progress', conclusion: null }),
          run({ id: 30433643, event: 'push', head_branch: 'v1.2.0', conclusion: 'success' }),
          run({
            id: 30433644,
            run_attempt: 2,
            event: 'pull_request',
            status: 'waiting',
            conclusion: null,
            html_url: 'https://evil.example/elsewhere'
          })
        ],
        57
      ),
      'github.com',
      IDENTITY
    )
    expect(answer).toEqual({
      total: 57,
      malformed: 0,
      duplicates: 0,
      runs: [
        {
          id: 30433642,
          number: 562,
          attempt: 1,
          workflow: 'Build',
          title: 'Update README.md',
          event: 'schedule',
          ref: 'main',
          sha: SHA,
          state: 'running',
          createdAt: '2026-12-10T09:00:00.000Z',
          updatedAt: '2026-12-10T09:05:00.000Z',
          url: 'https://github.com/Ada/Tool/actions/runs/30433642/attempts/1'
        },
        expect.objectContaining({ ref: 'v1.2.0', state: 'passed' }),
        expect.objectContaining({
          attempt: 2,
          state: 'waiting',
          url: 'https://github.com/Ada/Tool/actions/runs/30433644/attempts/2'
        })
      ]
    })
  })

  it('takes nothing of a page with a run of another repository', () => {
    expect(
      runsPage(
        page([run(), run({ repository: { id: 7, full_name: 'ada/tool' } })]),
        'github.com',
        IDENTITY
      )
    ).toBe('foreign')
  })

  it('leaves out and counts runs in a form it does not know', () => {
    const answer = runsPage(
      page([
        run({ status: 'completed', conclusion: 'exploded' }),
        run({ head_sha: 'not-a-sha' }),
        run({ created_at: '10 Dec 2026' }),
        run({ run_attempt: 0 }),
        run({ created_at: '2026-02-30T00:00:00Z' }),
        run({ status: 'queued', conclusion: 'success' }),
        run({ conclusion: 'action_required' })
      ]),
      'github.com',
      IDENTITY
    )
    expect(answer).toMatchObject({ malformed: 6, runs: [{ state: 'action-required' }] })
  })

  it('keeps branch and tag names as given and leaves out a ref that is no ref', () => {
    const marker = 'FICTIONAL_MARKER_X'
    const answer = runsPage(
      page([
        run({ id: 1, head_branch: 'release/v1.2' }),
        run({ id: 2, head_branch: 'v1.2.0' }),
        run({ id: 3, head_branch: `https://example.invalid/path?expires=1234&hmac=${marker}` }),
        run({ id: 4, head_branch: `https://example.invalid/download?X-Auth=${marker}` }),
        run({ id: 5, head_branch: `feature ${marker}` }),
        run({ id: 6, head_branch: `a:${marker}` })
      ]),
      'github.com',
      IDENTITY
    )
    expect(answer).toMatchObject({
      malformed: 4,
      runs: [
        { id: 1, ref: 'release/v1.2' },
        { id: 2, ref: 'v1.2.0' }
      ]
    })
    expect(JSON.stringify(answer)).not.toContain(marker)
  })

  it('leaves out a run whose event or ref is shaped like a credential, never rewriting it', () => {
    const marker = `ghp_${'a'.repeat(30)}`
    const answer = runsPage(
      page([run({ id: 1, event: marker }), run({ id: 2, head_branch: marker }), run({ id: 3 })]),
      'github.com',
      IDENTITY
    )
    expect(answer).toMatchObject({ malformed: 2, runs: [{ id: 3, event: 'push', ref: 'main' }] })
    expect(JSON.stringify(answer)).not.toContain(marker)
  })

  it('lists a run the page has twice once, at its newest attempt', () => {
    expect(
      runsPage(
        page([run({ run_attempt: 1 }), run({ run_attempt: 3 }), run({ run_attempt: 2 })]),
        'github.com',
        IDENTITY
      )
    ).toMatchObject({ duplicates: 2, runs: [{ id: 30433642, attempt: 3 }] })
  })

  it('redacts credentials in titles before cutting them to one line', () => {
    const token = `ghp_${'a'.repeat(36)}`
    const answer = runsPage(
      page([
        run({
          display_title: `Deploy\nwith ${token} https://cdn.example/a.zip?sig=fictional ${'x'.repeat(300)}`
        })
      ]),
      'github.com',
      IDENTITY
    )
    const title = answer !== null && answer !== 'foreign' ? answer.runs[0]?.title : undefined
    expect(title?.startsWith('Deploy with [redacted] https://cdn.example/a.zip xxx')).toBe(true)
    expect(title).toHaveLength(200)
  })
})

const fresh = (): Paging => ({
  pages: 0,
  total: null,
  listed: new Map(),
  more: false,
  gaps: new Set()
})
const read = (runs: Record<string, unknown>[], total: number) => {
  const answer = runsPage(page(runs, total), 'github.com', IDENTITY)
  if (answer === null || answer === 'foreign') throw new Error('not a page')
  return answer
}

/** A full page of 20 runs from id `from`, of 21 GitHub counts. */
const pageOf = (from: number) =>
  read(
    Array.from({ length: 20 }, (_, index) => run({ id: from + index })),
    21
  )

describe('pageListed', () => {
  it('reads on after a full page that sent one run twice', () => {
    const paging = fresh()
    const runs = pageListed(
      paging,
      read(
        [
          run({ id: 1, run_attempt: 1 }),
          run({ id: 1, run_attempt: 2 }),
          ...Array.from({ length: 18 }, (_, index) => run({ id: 100 + index }))
        ],
        40
      ),
      1
    )
    expect(runs).toHaveLength(19)
    expect(paging.more).toBe(true)
    expect(paging.listed.get(1)).toBe(2)
    expect([...paging.gaps]).toEqual(['drift'])
  })

  it('tells two full pages that GitHub counts as 21 runs apart as drift, not as complete', () => {
    const paging = fresh()
    pageListed(paging, pageOf(1), 1)
    expect(paging.gaps.size).toBe(0)
    expect(paging.more).toBe(true)
    expect(pageListed(paging, pageOf(101), 2)).toHaveLength(20)
    expect(paging.more).toBe(false)
    expect([...paging.gaps]).toEqual(['drift'])
  })

  it('takes a newer attempt from a later page in place of the earlier one, as drift', () => {
    const paging = fresh()
    pageListed(paging, read([run({ id: 1, run_attempt: 1 })], 1), 1)
    expect(paging.gaps.size).toBe(0)
    const runs = pageListed(paging, read([run({ id: 1, run_attempt: 2 })], 1), 2)
    expect(runs.map((each) => each.attempt)).toEqual([2])
    expect(paging.listed.get(1)).toBe(2)
    expect([...paging.gaps]).toEqual(['drift'])
  })
})

/** A job as `GET .../runs/{id}/attempts/{n}/jobs` lists it; made up. */
const job = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 399444496,
  run_id: 30433642,
  run_attempt: 2,
  name: 'Test · Linux',
  status: 'completed',
  conclusion: 'failure',
  html_url: 'https://github.com/Ada/Tool/actions/runs/30433642/job/399444496',
  steps: [{ name: 'Run tests', status: 'completed', conclusion: 'failure', number: 3 }],
  ...fields
})

describe('jobsPage', () => {
  it('keeps the jobs of the attempt asked for', () => {
    expect(
      jobsPage(
        JSON.stringify({
          total_count: 3,
          jobs: [job(), job({ id: 399444497, name: 'Lint', status: 'queued', conclusion: null })]
        }),
        30433642,
        2
      )
    ).toEqual({
      total: 3,
      malformed: 0,
      jobs: [
        { id: 399444496, name: 'Test · Linux', state: 'failed' },
        { id: 399444497, name: 'Lint', state: 'queued' }
      ]
    })
  })

  it('takes nothing of an answer listing a job twice or more jobs than it counts', () => {
    expect(
      jobsPage(JSON.stringify({ total_count: 2, jobs: [job(), job()] }), 30433642, 2)
    ).toBeNull()
    expect(
      jobsPage(JSON.stringify({ total_count: 1, jobs: [job(), job({ id: 2 })] }), 30433642, 2)
    ).toBeNull()
  })

  it('counts jobs without a real id as malformed and keeps the rest', () => {
    expect(
      jobsPage(
        JSON.stringify({
          total_count: 4,
          jobs: [
            job({ id: null }),
            job({ id: 0 }),
            job({ id: 7, status: 'queued', conclusion: 'success' }),
            job()
          ]
        }),
        30433642,
        2
      )
    ).toEqual({
      total: 4,
      malformed: 3,
      jobs: [{ id: 399444496, name: 'Test · Linux', state: 'failed' }]
    })
  })

  it('takes nothing of an answer with a job of another attempt', () => {
    expect(
      jobsPage(
        JSON.stringify({ total_count: 2, jobs: [job(), job({ run_attempt: 1 })] }),
        30433642,
        2
      )
    ).toBeNull()
  })
})
