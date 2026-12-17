import type { LatestRelease } from './repository-health-api'

/** A published release of a repository's history: never a draft. */
export type PublishedRelease = LatestRelease & {
  /** GitHub's numeric release ID: what the release is known by, not its tag. */
  id: number
  prerelease: boolean
}

/** A repository's published releases as this opening read them. */
export type ReleaseHistory = {
  /** Newest published first; one each, by ID. */
  releases: PublishedRelease[]
  /** Pages read, {@link RELEASE_PAGE_SIZE} releases a page, most recently created first. */
  pagesRead: number
  /**
   * Why no more can be read: GitHub listed them all, this opening read as many pages as it reads,
   * or GitHub's paging didn't move on. Null when more can be asked for.
   */
  end: 'all-read' | 'page-limit' | 'stalled' | null
  /** Published releases left out because GitHub described them in a form this app doesn't show. */
  unreadable: number
}

/** Releases read a page. GitHub orders them by when they were created, not published. */
export const RELEASE_PAGE_SIZE = 10

/** The most pages of one repository's releases an opening reads. */
export const RELEASE_PAGE_LIMIT = 5

/** Release notes are cut past this many characters, and said to be. */
export const RELEASE_NOTES_LIMIT = 20_000
