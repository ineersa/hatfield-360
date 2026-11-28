import { describe, expect, it } from 'vitest'
import { StartupConfirmation } from './startup-confirmation'

const option = 'I am using this for local development'

describe('startup confirmation', () => {
  it('matches the option once, though a TUI draws it in pieces between escape sequences', () => {
    const confirmation = new StartupConfirmation(option)
    expect(
      confirmation.feed('\u001b]0;claude\u0007\u001b[2J\u001b[1;1HLoading development channels\r\n')
    ).toBe(false)
    expect(confirmation.feed('\u001b[3;3H❯ 1. I am \u001b[1musing\u001b[22m this')).toBe(false)
    expect(confirmation.feed('\u001b[3;20Hfor local\u001b[3;30Hdevelop')).toBe(false)
    expect(confirmation.feed('ment\r\n  2. Exit')).toBe(true)
    expect(confirmation.feed(`❯ 1. ${option}`)).toBe(false)
  })

  it('stops looking once the program is well past its startup output', () => {
    const confirmation = new StartupConfirmation(option)
    expect(confirmation.feed('x'.repeat(600 * 1024))).toBe(false)
    expect(confirmation.feed(option)).toBe(false)
  })
})
