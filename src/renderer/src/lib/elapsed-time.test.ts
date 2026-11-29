import { describe, expect, it } from 'vitest'
import { ageText } from './elapsed-time'

const now = Date.parse('2026-06-15T12:00:00Z')
const before = (iso: string): string => ageText(Date.parse(iso), now)

describe('ageText', () => {
  it('names the largest whole unit, singular for one', () => {
    expect(before('2026-06-15T11:59:30Z')).toBe('just now')
    expect(before('2026-06-15T11:59:00Z')).toBe('1 minute ago')
    expect(before('2026-06-15T09:30:00Z')).toBe('2 hours ago')
    expect(before('2026-06-14T12:00:00Z')).toBe('1 day ago')
    expect(before('2026-06-01T12:00:00Z')).toBe('2 weeks ago')
    expect(before('2025-10-15T12:00:00Z')).toBe('8 months ago')
    expect(before('2025-06-20T12:00:00Z')).toBe('11 months ago')
    expect(before('2024-06-15T12:00:00Z')).toBe('2 years ago')
  })

  it('says just now for a time ahead of the clock', () => {
    expect(before('2026-06-16T12:00:00Z')).toBe('just now')
  })
})
