import { followNotice } from './notification-store'

const showCatalogNotice = followNotice((body) => ({
  severity: 'error',
  title: 'Recent sessions',
  body
}))
let catalogFailure = { id: 0, key: '' }

/** Which catalog failed and how, without the printed reason, which can differ on every run (times, pids). */
const failureKey = (error: string): string =>
  error.replace(/\s\((?<status>[^:()]*)(?::.*)?\)\.$/, ' ($<status>).')

/**
 * A notification when a catalog fails, or fails differently (another catalog, another exit
 * status), not again on each refresh; its toast closes once the catalog reads cleanly.
 */
export function reportCatalogFailures(errors: readonly string[]): void {
  const key = errors.map(failureKey).join('\n')
  if (key === catalogFailure.key) return
  catalogFailure = { id: catalogFailure.id + 1, key }
  showCatalogNotice(key ? { id: catalogFailure.id, message: errors.join('\n') } : null)
}
