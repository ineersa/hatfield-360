import { describe, expect, it } from 'vitest'
import { identityAnswer, restGetArgs, restProblem } from './repository-rest'

describe('restGetArgs', () => {
  it('asks for a repository path by GET on the account host only', () => {
    expect(restGetArgs('github.com', 'repos/ada/tool/actions/runs?per_page=20&page=2')).toEqual([
      'api',
      '--hostname',
      'github.com',
      '--method',
      'GET',
      'repos/ada/tool/actions/runs?per_page=20&page=2'
    ])
  })

  it('refuses paths that could leave the repository, carry text or read as a flag', () => {
    expect(restGetArgs('github.com', 'repos/ada/../actions/runs')).toBeNull()
    expect(restGetArgs('github.com', 'repos/ada/tool/actions/runs?branch=main')).toBeNull()
    expect(restGetArgs('github.com', '--paginate')).toBeNull()
    expect(restGetArgs('github.com', 'https://evil.example/repos/ada/tool')).toBeNull()
    expect(restGetArgs('evil.example', 'repos/ada/tool')).toBeNull()
  })
})

const failed = (stderr: string): Parameters<typeof restProblem>[0] => ({
  exitCode: 1,
  stdout: '{"message":"Not Found"}',
  stderr,
  timedOut: false
})

describe('restProblem', () => {
  it('says only that GitHub would not show it for a 404 or 403', () => {
    expect(restProblem(failed('gh: Not Found (HTTP 404)'))).toBe('cannot-read')
    expect(restProblem(failed('gh: Resource not accessible by integration (HTTP 403)'))).toBe(
      'cannot-read'
    )
  })

  it('tells a used-up rate limit from access', () => {
    expect(restProblem(failed('gh: API rate limit exceeded for user ID 1. (HTTP 403)'))).toBe(
      'rate-limited'
    )
  })
})

const repository = (fields: Record<string, unknown>): string =>
  JSON.stringify({ id: 1296269, full_name: 'Ada/Tool', archived: false, ...fields })

describe('identityAnswer', () => {
  it('takes the repository under the name GitHub gives it, case aside', () => {
    expect(identityAnswer(repository({}), 'ada/tool')).toEqual({
      kind: 'repository',
      identity: { id: 1296269, repository: 'Ada/Tool' }
    })
  })

  it('tells a renamed or moved repository and an archived one apart from an answer', () => {
    expect(identityAnswer(repository({ full_name: 'ada/tool-next' }), 'ada/tool')).toEqual({
      kind: 'moved'
    })
    expect(identityAnswer(repository({ archived: true }), 'ada/tool')).toEqual({
      kind: 'archived'
    })
    expect(identityAnswer(repository({ id: '1296269' }), 'ada/tool')).toBeNull()
  })
})
