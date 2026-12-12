import type { NumberRange } from '../../../../shared/settings-api'

// Rounds away float noise from stepping by 0.1 (1.2 + 0.1 is 1.3000000000000003).
const tidy = (value: number): number => Math.round(value * 1e6) / 1e6

/** `value` kept within the range; a range that steps by whole numbers holds only whole numbers. */
export function clampToRange(value: number, range: NumberRange): number {
  const whole = Number.isInteger(range.step) ? Math.round(value) : value
  return tidy(Math.min(range.max, Math.max(range.min, whole)))
}

/** What typed `text` stands for in the range, or null when it isn't a number. */
export function typedNumber(text: string, range: NumberRange): number | null {
  const value = Number(text)
  return text.trim() === '' || !Number.isFinite(value) ? null : clampToRange(value, range)
}
