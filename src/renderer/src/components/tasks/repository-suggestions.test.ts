import { describe, expect, it } from 'vitest'
import type { SuggestedRepositories } from '../../../../shared/task-board-api'
import { matchingSuggestions, suggestionGaps } from './repository-suggestions'

const account = (
  repositories: string[],
  rest: Partial<SuggestedRepositories> = {}
): SuggestedRepositories => ({
  host: 'github.com',
  login: 'ada',
  repositories,
  more: false,
  partial: false,
  problem: null,
  ...rest
})

const ACCOUNTS = [
  account(['acme/web-app', 'ada/Notes', 'acme/App']),
  account(['acme.ghe.com/acme/app'], { host: 'acme.ghe.com', login: 'ada_acme' })
]
const ids = (query: string) => matchingSuggestions(ACCOUNTS, [], query).map((each) => each.id)

describe('matchingSuggestions', () => {
  it('lists everything in GitHub’s order with nothing typed', () => {
    expect(ids('  ')).toEqual(['acme/web-app', 'ada/Notes', 'acme/App', 'acme.ghe.com/acme/app'])
  })

  it('matches owner, name or host in any case, names starting with the text first', () => {
    expect(ids('APP')).toEqual(['acme/App', 'acme.ghe.com/acme/app', 'acme/web-app'])
    expect(ids('ada')).toEqual(['ada/Notes'])
    expect(ids('ghe.com')).toEqual(['acme.ghe.com/acme/app'])
    expect(ids('GitHub.com')).toEqual(['acme/web-app', 'ada/Notes', 'acme/App'])
    // github.com isn't in its names as listed: a part of it isn't a match for them all.
    expect(ids('hub')).toEqual([])
    expect(ids('nothing')).toEqual([])
  })

  it('takes a named host for that host’s repositories only, github.com too', () => {
    expect(ids('GitHub.com/')).toEqual(['acme/web-app', 'ada/Notes', 'acme/App'])
    expect(ids('GitHub.com/ACME/a')).toEqual(['acme/App'])
    expect(ids('github.com/acme/web-app')).toEqual(['acme/web-app'])
    expect(ids('acme.ghe.com/acme/app')).toEqual(['acme.ghe.com/acme/app'])
    expect(ids('other.ghe.com/acme/app')).toEqual([])
    expect(ids('github.com/app')).toEqual([])
  })

  it('marks a repository added only for the account it is listed for', () => {
    const board = [
      { id: 'Acme/app', added: { origin: 'added', account: 'ada' } },
      { id: 'ada/notes', added: { origin: 'added', account: 'lin' } },
      { id: 'acme/web-app', added: null }
    ] as const
    expect(
      matchingSuggestions(ACCOUNTS, board, '')
        .filter((each) => each.added)
        .map((each) => each.id)
    ).toEqual(['acme/App'])
  })
})

describe('suggestionGaps', () => {
  it('says what isn’t listed, claiming no total, and nothing once everything is', () => {
    expect(suggestionGaps({ status: 'listed', accounts: ACCOUNTS })).toBeNull()
    expect(
      suggestionGaps({
        status: 'listed',
        accounts: [
          account(['acme/app', 'acme/api'], {
            more: true,
            partial: true,
            problem: 'GitHub’s list of github.com broke off.'
          }),
          account([], { host: 'acme.ghe.com', problem: 'gh couldn’t reach acme.ghe.com.' })
        ]
      })
    ).toBe(
      'GitHub’s list of github.com broke off. Only the most recently pushed on github.com are listed. GitHub didn’t give every repository on github.com. gh couldn’t reach acme.ghe.com. Type the full name of any other.'
    )
    expect(
      suggestionGaps({ status: 'listed', accounts: [account(['acme/app'], { partial: true })] })
    ).toBe('GitHub didn’t give every repository on github.com. Type the full name of any other.')
  })
})
