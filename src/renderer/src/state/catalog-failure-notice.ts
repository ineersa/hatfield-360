import { followNotice } from './notification-store'

const showCatalogNotice = followNotice((body) => ({
  severity: 'error',
  title: 'Recent sessions',
  body
}))
let catalogFailure = { id: 0, message: '' }

/** A notification when the catalog's failures appear or change, not again on each refresh; none once it reads cleanly. */
export function reportCatalogFailures(errors: readonly string[]): void {
  const message = errors.join('\n')
  if (message === catalogFailure.message) return
  catalogFailure = { id: catalogFailure.id + 1, message }
  showCatalogNotice(message ? catalogFailure : null)
}
