import { describe, expect, it } from 'vitest'
import { isGoneProcessError, ProcessEnded } from './linux-process-identity'

const withCode = (code: string): Error => Object.assign(new Error(code), { code })

describe('process gone classification', () => {
  it('treats vanishing or zombie processes as gone and keeps other errors ambiguous', () => {
    expect(isGoneProcessError(withCode('ENOENT'))).toBe(true)
    expect(isGoneProcessError(withCode('ESRCH'))).toBe(true)
    expect(isGoneProcessError(new ProcessEnded())).toBe(true)
    expect(isGoneProcessError(withCode('EACCES'))).toBe(false)
    expect(isGoneProcessError(new Error('Invalid process observation'))).toBe(false)
  })
})
