const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** How long ago `at` was, short: `5m`, `3h`, `yesterday`, `4d`. */
export function elapsedSince(at: number, now: number): string {
  const elapsed = now - at
  if (elapsed < HOUR) return `${Math.max(1, Math.round(elapsed / MINUTE))}m`
  if (elapsed < DAY) return `${Math.round(elapsed / HOUR)}h`
  if (elapsed < 2 * DAY) return 'yesterday'
  return `${Math.floor(elapsed / DAY)}d`
}

/** `5m ago`, `yesterday`, `4d ago`; from now unless `now` is given. */
export function agoText(at: number, now = Date.now()): string {
  const elapsed = elapsedSince(at, now)
  return elapsed === 'yesterday' ? elapsed : `${elapsed} ago`
}

const AGE_UNITS: readonly [string, number][] = [
  ['year', 365 * DAY],
  ['month', 30 * DAY],
  ['week', 7 * DAY],
  ['day', DAY],
  ['hour', HOUR],
  ['minute', MINUTE]
]

/** How long ago `at` was in words, as git and VS Code say it: `3 days ago`, `8 months ago`. */
export function ageText(at: number, now = Date.now()): string {
  const elapsed = now - at
  for (const [unit, size] of AGE_UNITS) {
    // A month is 30 days: 360 to 364 days are still 11 months, not 12.
    const count = Math.min(Math.floor(elapsed / size), unit === 'month' ? 11 : Infinity)
    if (count >= 1) return `${count} ${unit}${count === 1 ? '' : 's'} ago`
  }
  return 'just now'
}
