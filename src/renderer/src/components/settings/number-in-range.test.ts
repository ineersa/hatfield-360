import { describe, expect, it } from 'vitest'
import { typedNumber } from './number-in-range'

describe('typedNumber', () => {
  it('rounds a fraction typed into a whole-number range', () => {
    expect(typedNumber('13.6', { min: 8, max: 32, step: 1 })).toBe(14)
  })

  it('keeps a fraction in a range that steps by fractions', () => {
    expect(typedNumber('1.25', { min: 1, max: 2, step: 0.1 })).toBe(1.25)
  })

  it('clamps to the range after rounding', () => {
    expect(typedNumber('32.4', { min: 8, max: 32, step: 1 })).toBe(32)
    expect(typedNumber('3', { min: 8, max: 32, step: 1 })).toBe(8)
  })

  it('reads blank or non-numeric text as nothing', () => {
    expect(typedNumber(' ', { min: 8, max: 32, step: 1 })).toBeNull()
    expect(typedNumber('1e', { min: 8, max: 32, step: 1 })).toBeNull()
  })
})
