import type { GitHubAccount } from './github-attention-api'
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
  /** A release came again on a later page: GitHub's list moved between pages, some may be missing. */
  repeated: boolean
}

/** Releases read a page. GitHub orders them by when they were created, not published. */
export const RELEASE_PAGE_SIZE = 10

/** The most pages of one repository's releases an opening reads. */
export const RELEASE_PAGE_LIMIT = 5

/** Release notes are cut past this many characters, and said to be. */
export const RELEASE_NOTES_LIMIT = 20_000

/** Why a repository's release history isn't read: decided in main from what gh and GitHub confirm now. */
export type ReleasesRefusal =
  | 'no-gh'
  | 'signed-out'
  | 'accounts-failed'
  /** The account asked for isn't one gh confirms now. */
  | 'account'
  /** Not a repository the account reads health for now: only contributed to, untracked or archived as listed. */
  | 'not-tracked'
  /** GitHub reports it archived. */
  | 'archived'

/** Why a read stopped, in fixed kinds: GitHub's own words are never passed on. */
export type ReleasesProblem =
  /** GitHub didn't show the repository to the account: no access, or renamed, moved or deleted. */
  | 'cannot-read'
  /** GitHub answers for another repository under this name now: nothing read before is shown. */
  | 'moved'
  /** A release opened isn't the one listed any more (gone, made a draft or edited). */
  | 'release-changed'
  | 'rate-limited'
  | 'offline'
  | 'failed'
  | 'unknown-form'
  /** The account, its tracking or this page changed while it read: what it read is dropped. */
  | 'changed'

export type ReleasesListing =
  | { status: 'refused'; reason: ReleasesRefusal }
  | { status: 'problem'; problem: ReleasesProblem }
  /** Another page of this listing is being read: nothing was read. */
  | { status: 'busy' }
  | {
      status: 'ready'
      /** The listing this answer belongs to; a newer one replaces it. */
      listing: number
      history: ReleaseHistory
      readAt: string
    }

export type ReleaseNotesAnswer =
  | { status: 'refused'; reason: ReleasesRefusal }
  | { status: 'problem'; problem: ReleasesProblem }
  /** This release's notes are being read already. */
  | { status: 'busy' }
  /** Not a release this listing shows. */
  | { status: 'not-listed' }
  | {
      status: 'ready'
      release: number
      /** Markdown as written, credentials and link query strings taken out, then cut. */
      notes: string
      truncated: boolean
    }

/** A repository of an account, as the renderer names it; main decides whether it is read. */
type ReleasesTarget = { account: GitHubAccount; repository: string }

export const RELEASE_HISTORY_CHANNELS = {
  open: 'release-history:open',
  more: 'release-history:more',
  notes: 'release-history:notes',
  close: 'release-history:close'
} as const

export type ReleaseHistoryApi = {
  /**
   * Starts a listing of the repository's published releases, replacing this page's earlier one, and
   * reads its first page. `request` is the page's own number for it (positive, increasing), by
   * which it closes the listing before main has answered.
   */
  openReleaseHistory: (target: ReleasesTarget, request: number) => Promise<ReleasesListing>
  /** Reads the listing's next page; nothing for one that isn't the latest. */
  moreReleaseHistory: (listing: number) => Promise<ReleasesListing>
  /** Reads the notes of a release the listing shows, by its ID. */
  readReleaseNotes: (listing: number, release: number) => Promise<ReleaseNotesAnswer>
  /** Forgets the listing the page's `request` started, begun or not, unless a newer one replaced it. */
  closeReleaseHistory: (request: number) => Promise<void>
}
