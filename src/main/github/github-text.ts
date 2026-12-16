const REDACTED = '[redacted]'

/** Credentials that have a recognisable shape: GitHub, cloud and chat tokens, JWTs, private keys. */
const TOKENS: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(Bearer|token)\s+[A-Za-z0-9._~+/=-]{20,}/gi
]

/** `scheme://user:password@` in any URL. */
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@<>"'`]+@/gi

/** Query parameters that sign or authorize a URL (S3, GCS, Azure SAS, OAuth, API keys). */
const SIGNED_PARAMETERS =
  /([?&](?:x-amz-[a-z-]+|x-goog-[a-z-]+|sig|signature|se|sp|sv|skoid|sktid|token|access_token|id_token|refresh_token|api_key|apikey|key|code|client_secret|password|secret|auth|jwt)=)[^&#\s)"'<>`\]]*/gi

/**
 * Text from GitHub or a project's configuration, fit to show: token-shaped strings, URL
 * credentials and signing query parameters are replaced by `[redacted]`; nothing else changes and
 * nothing is cut.
 */
export function githubText(text: string): string {
  let clean = text.replace(URL_CREDENTIALS, (_whole, scheme: string) => scheme)
  clean = clean.replace(SIGNED_PARAMETERS, (_whole, name: string) => `${name}${REDACTED}`)
  for (const token of TOKENS)
    clean = clean.replace(token, (whole, prefix?: string) =>
      typeof prefix === 'string' && /^(bearer|token)$/i.test(prefix)
        ? `${prefix} ${REDACTED}`
        : REDACTED
    )
  return clean
}

/**
 * A credential written as a setting, variable or header: `password: x`, `GH_TOKEN=x`,
 * `Authorization: Basic x`, and its whole value: a quoted one to its closing quote, one in
 * backticks to the same run of backticks, anything else to the next space. A quote or backtick run
 * left open takes the rest of the line. Only backticks closing the value are given back, for
 * Markdown's code spans.
 */
const SECRET_SETTING =
  /\b((?:[a-z\d]+[_-])+(?:key|token|secret|password|passwd|pwd|pass)|(?:proxy-)?authorization|password|passwd|pwd|passphrase|secret|apikey|token|cookie)(["']?\s*[:=]\s*)(?:(?:bearer|basic|token|digest)\s+)?(?:"[^"\n]*(?:"|$)|'[^'\n]*(?:'|$)|(`+)[^\n]*?(?:\3|$)|\S*?(`*)(?=\s|$))/gim
const BASIC_CREDENTIAL = /\b(basic|digest)\s+(?=[a-z\d+/]*[\d+/=])[a-z\d+/]{8,}={0,2}/gi

/**
 * {@link githubText}, and credentials written as settings, variables or headers (`GH_TOKEN=x`,
 * `password: x`, `Authorization: Basic x`) redacted too, whole; Markdown and other text stay as
 * written.
 */
export const credentialFreeText = (text: string): string =>
  githubText(text)
    .replace(
      SECRET_SETTING,
      (_whole, name: string, separator: string, _ticks?: string, closing?: string) =>
        `${name}${separator}[redacted]${closing ?? ''}`
    )
    .replace(BASIC_CREDENTIAL, '$1 [redacted]')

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
  githubText(name) === name
