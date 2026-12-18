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

/**
 * `scheme://user:password@` (or `user@`) in any URL, and `//user:password@` in a protocol-relative
 * one (its `//` where a link starts: at the text's start, after a space, bracket, quote or `=`).
 * Only the authority before the first `/`, `?` or `#`: an `@` in a path or query stays.
 */
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/|(?<![^\s(<[\]"'=])\/\/)[^\s/?#@<>"'`]+@/gi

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

/** The name of a credential written as a setting, variable or header, and what puts its value. */
const SECRET_SETTING =
  /\b((?:[a-z\d]+[_-])+(?:key|token|secret|password|passwd|pwd|pass)|(?:proxy-)?authorization|password|passwd|pwd|passphrase|secret|apikey|token|cookie)(["']?\s*[:=]\s*)(?:(?:bearer|basic|token|digest)\s+)?/gi
const BASIC_CREDENTIAL = /\b(basic|digest)\s+(?=[a-z\d+/]*[\d+/=])[a-z\d+/]{8,}={0,2}/gi

const lineEnd = (text: string, from: number): number => {
  const line = text.indexOf('\n', from)
  return line === -1 ? text.length : line
}

/**
 * Where the credential value starting at `start` ends, erring long: a quoted one at its closing
 * quote (escaped quotes don't close it), one in backticks at the same run of backticks, either left
 * open at the end of the line; then, as anything else, at the next whitespace, so nothing joined to
 * an apparent end survives.
 */
function valueEnd(text: string, start: number): number {
  const first = text[start]
  let end = start
  if (first === '"' || first === "'") {
    const line = lineEnd(text, start)
    end = line
    for (let at = start + 1; at < line; at++) {
      if (text[at] === '\\') at++
      else if (text[at] === first) {
        end = at + 1
        break
      }
    }
  } else if (first === '`') {
    const run = /^`+/.exec(text.slice(start))?.[0] ?? '`'
    const close = text.indexOf(run, start + run.length)
    const line = lineEnd(text, start)
    end = close !== -1 && close < line ? close + run.length : line
  }
  return end + (/^\S*/.exec(text.slice(end))?.[0].length ?? 0)
}

/**
 * {@link githubText}, and credentials written as settings, variables or headers (`GH_TOKEN=x`,
 * `password: x`, `Authorization: Basic x`) redacted with their whole value (see valueEnd); only
 * backticks ending the value are given back, for Markdown's code spans. Other text stays as written.
 */
export function credentialFreeText(text: string): string {
  const clean = githubText(text)
  const names = new RegExp(SECRET_SETTING.source, SECRET_SETTING.flags)
  let redacted = ''
  let from = 0
  for (let found = names.exec(clean); found !== null; found = names.exec(clean)) {
    const [whole, name = '', separator = ''] = found
    const start = found.index + whole.length
    const end = valueEnd(clean, start)
    const ticks = /`*$/.exec(clean.slice(start, end))?.[0] ?? ''
    redacted += `${clean.slice(from, found.index)}${name}${separator}[redacted]${ticks}`
    from = end
    names.lastIndex = end
  }
  return (redacted + clean.slice(from)).replace(BASIC_CREDENTIAL, '$1 [redacted]')
}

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
