import { describe, expect, it } from 'vitest'
import { launchPrompt } from './agent-launch-prompt'

describe('launchPrompt', () => {
  it('asks for a pull request’s feedback and checks, on its own branch only', () => {
    expect(
      launchPrompt({
        kind: 'pull-request',
        host: 'github.com',
        repository: 'ada/tool',
        number: 7
      })
    ).toBe(
      'Review the feedback and failing checks on https://github.com/ada/tool/pull/7, address the necessary changes locally, and run the project’s validation checks. Before editing, verify that this checkout is on the pull request’s own branch; if it isn’t, stop and ask instead of switching branches.'
    )
  })

  it('asks for an issue’s fix', () => {
    expect(
      launchPrompt({ kind: 'issue', host: 'github.com', repository: 'ada/tool', number: 12 })
    ).toBe(
      'Investigate https://github.com/ada/tool/issues/12, implement the appropriate fix locally, and run the project’s validation checks.'
    )
  })

  it('asks for a repository’s Dependabot report on the account’s own host', () => {
    expect(
      launchPrompt({ kind: 'security', host: 'acme.ghe.com', repository: 'team/app.js' })
    ).toBe(
      'Review the Dependabot alerts at https://acme.ghe.com/team/app.js/security/dependabot and fix the affected dependencies. Run the project’s validation checks.'
    )
  })
})
