import { describe, expect, it } from 'vitest'
import type {
  AttentionSource,
  IncomingRepository,
  IssueItem
} from '../../../../shared/github-attention-api'
import { attentionRepositories } from './attention-repositories'

const tracked = (repository: string): IncomingRepository => ({
  repository,
  id: null,
  owned: false,
  tracked: true,
  readAt: null,
  baselineAt: null,
  evidence: null,
  partial: false,
  problem: null,
  excluded: null
})

const issueIn = (host: string, repository: string): IssueItem => ({
  key: `${host}/${repository}#1`,
  id: null,
  repositoryId: null,
  kind: 'issue',
  host,
  repository,
  number: 1,
  title: 'Report',
  url: `https://${host}/${repository}/issues/1`,
  reason: 'new-issue',
  quote: null,
  responses: [],
  responsesPartial: false,
  activityAt: '2026-12-12T09:00:00Z',
  marks: { responseAt: null, changeRequests: [], failingChecks: [], conflicting: false },
  author: 'lin',
  createdAt: '2026-12-12T09:00:00Z',
  excerpt: '',
  comments: 0,
  workflow: 'none',
  confirmed: true
})

const source = (
  host: string,
  owned: string[],
  stopped: string[],
  repositories: IncomingRepository[],
  items: IssueItem[]
): AttentionSource => ({
  account: { host, login: 'octo' },
  syncedAt: null,
  problem: null,
  total: 0,
  items,
  incoming: {
    syncedAt: null,
    problem: null,
    owned: owned.map((repository) => ({
      repository,
      id: null,
      fork: false,
      archived: false,
      issuesEnabled: true,
      openIssues: 0
    })),
    ownedTotal: owned.length,
    stopped,
    repositories
  },
  triage: {},
  visibility: { status: 'ready', ignored: [], hidden: [] }
})

describe('attentionRepositories', () => {
  it('names the repositories Attention knows as Add project takes them, each once, in order', () => {
    const names = attentionRepositories({
      status: 'ready',
      sources: [
        source(
          'github.com',
          ['octo/tools', 'octo/old'],
          ['octo/old'],
          [tracked('acme/widgets')],
          [issueIn('github.com', 'Acme/Widgets'), issueIn('github.com', 'lin/site')]
        ),
        source('acme.ghe.com', ['team/app'], [], [], [])
      ],
      workspaceRepositories: ['github.com/octo/tools', 'acme.ghe.com/team/cli']
    })
    // Stopped ones are left out, as Attention leaves them; a ghe.com tenant's keep their host.
    expect(names).toEqual([
      'acme.ghe.com/team/app',
      'acme.ghe.com/team/cli',
      'acme/widgets',
      'lin/site',
      'octo/tools'
    ])
  })

  it('names none while Attention has nothing to show', () => {
    expect(attentionRepositories({ status: 'no-gh' })).toEqual([])
    expect(attentionRepositories({ status: 'failed', message: 'Not read.' })).toEqual([])
  })
})
