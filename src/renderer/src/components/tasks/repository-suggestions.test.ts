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
    expect(ids('github.com/acme/a')).toEqual(['acme/App', 'acme.ghe.com/acme/app'])
    expect(ids('nothing')).toEqual([])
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
          account(['acme/app', 'acme/api'], { more: true }),
          account([], { host: 'acme.ghe.com', problem: 'gh couldn’t reach acme.ghe.com.' })
        ]
      })
    ).toBe(
      'Only the 2 most recently pushed on github.com are listed. gh couldn’t reach acme.ghe.com. Type the full name of any other.'
    )
    expect(
      suggestionGaps({ status: 'listed', accounts: [account(['acme/app'], { partial: true })] })
    ).toBe('GitHub didn’t list every repository on github.com. Type the full name of any other.')
  })
})
