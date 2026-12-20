import { credentialFreeText, githubText } from '../../shared/credential-text'

export { credentialFreeText, githubText }

/** `owner/repo`, as GitHub names repositories. */
export const REPOSITORY_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

/**
 * Whether `name` is a repository name this app keeps, shows, sends over IPC or asks GitHub about:
 * `owner/repo`, and nothing in it shaped like a credential (a token can fit GitHub's name rules).
 */
export const safeRepository = (name: unknown): name is string =>
  typeof name === 'string' &&
  name.length <= 200 &&
  REPOSITORY_NAME.test(name) &&
  // `.` and `..` are no names: in a link they would point at another page.
  name.split('/').every((part) => part !== '.' && part !== '..') &&
  githubText(name) === name

/** GitHub's global ids: `PR_kwDO…` and the older base64 kind. */
const NODE_ID = /^[A-Za-z0-9_=+/-]{4,120}$/

/**
 * Whether `id` is one of GitHub's ids this app keeps, matches by and sends over IPC: nothing else,
 * and nothing in it shaped like a credential.
 */
export const safeNodeId = (id: unknown): id is string =>
  typeof id === 'string' && NODE_ID.test(id) && credentialFreeText(id) === id

/** GitHub's page cursors: short, opaque, base64-like; one shaped like a credential is none. */
const CURSOR = /^[A-Za-z0-9+/=_-]{1,200}$/

/** A cursor fit to keep and pass back to `gh`: nothing else is ever sent on. */
export const safeCursor = (value: unknown): value is string =>
  typeof value === 'string' && CURSOR.test(value) && credentialFreeText(value) === value
