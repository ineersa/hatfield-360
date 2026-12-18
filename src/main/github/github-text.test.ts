import { describe, expect, it } from 'vitest'
import { credentialFreeText, githubText, safeRepository } from './github-text'

// Synthetic values in the shapes real credentials take; none is or was a credential.
const FAKE_PAT = `ghp_${'A1b2C3d4E5'.repeat(4)}`
const FAKE_FINE_GRAINED = `github_pat_${'11AAAAAAA0'.repeat(3)}_${'xYz9'.repeat(10)}`
const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJleGFtcGxlIn0.c2lnbmF0dXJlLWV4YW1wbGU'

describe('credentialFreeText', () => {
  // A harmless marker standing in for a credential's value: it must never survive.
  const MARK = 'SENTINEL'

  it('redacts credentials written as headers, variables or settings, keeping Markdown where safe', () => {
    expect(
      credentialFreeText(
        '## Setup\n\nRun with `GH_TOKEN=abc123def` first.\n\n- password: hunter2\n- See [the guide](https://example.com/guide).'
      )
    ).toBe(
      '## Setup\n\nRun with `GH_TOKEN=[redacted]` first.\n\n- password: [redacted]\n- See [the guide](https://example.com/guide).'
    )
    expect(credentialFreeText('Set `password: hunter2` first')).toBe(
      'Set `password: [redacted]` first'
    )
    expect(credentialFreeText('Basic dXNlcjpwYXNzd29yZA== in a header')).toBe(
      'Basic [redacted] in a header'
    )
    expect(credentialFreeText('Fix the login page (#212)')).toBe('Fix the login page (#212)')
  })

  it('takes the whole value, however it is quoted or delimited, and fails closed when left open', () => {
    for (const text of [
      `password: left\`${MARK}`,
      `password: left\`\`${MARK}\` done`,
      `GH_TOKEN=\`\`${MARK}\`\``,
      `GH_TOKEN=\`\`left \` ${MARK}\`\` done`,
      `password="left ${MARK}"`,
      `password='left ${MARK}'`,
      `"password": "left ${MARK}"`,
      `password="left ${MARK}`,
      `password: \`left ${MARK}`,
      `Authorization: Basic left\`${MARK}`,
      `Authorization: "Bearer left ${MARK}"`,
      `api_key=left;${MARK}`,
      `password: left,${MARK}`,
      `secret:\n${MARK}`,
      JSON.stringify({ password: `left"${MARK}` }),
      JSON.stringify({ password: `left" ${MARK} more` }),
      JSON.stringify({ password: `left\\" ${MARK}` }),
      `GH_TOKEN=\`left\`${MARK}`,
      `password="left"${MARK}`,
      `password='left\\' ${MARK}'`
    ])
      expect(credentialFreeText(`Before ${text}\nAfter`)).not.toContain(MARK)
    // Closed delimiters end the value: what follows stays.
    expect(credentialFreeText(`password="a b" then ${MARK}`)).toBe(
      `password=[redacted] then ${MARK}`
    )
    expect(credentialFreeText(`\`token: \`\`x\`\`\` and ${MARK}`)).toBe(
      // Backticks ending the value are given back: nothing of it but backticks.
      `\`token: [redacted]\`\`\` and ${MARK}`
    )
  })
})

describe('githubText', () => {
  it('replaces token-shaped strings, keeping the words around them', () => {
    expect(githubText(`Set GH_TOKEN=${FAKE_PAT} before running.`)).toBe(
      'Set GH_TOKEN=[redacted] before running.'
    )
    expect(githubText(`${FAKE_FINE_GRAINED} and ${FAKE_JWT}`)).toBe('[redacted] and [redacted]')
    expect(githubText(`Authorization: Bearer ${'q'.repeat(32)}`)).toBe(
      'Authorization: Bearer [redacted]'
    )
    expect(
      githubText(
        'key:\n-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----\nend'
      )
    ).toBe('key:\n[redacted]\nend')
  })

  it('drops URL credentials and signing parameters, leaving the link usable', () => {
    expect(githubText('Clone https://user:s3cret@github.com/acme/app.git now')).toBe(
      'Clone https://github.com/acme/app.git now'
    )
    // Protocol-relative ones too, a user name alone included; an `@` past the host stays.
    expect(
      githubText(
        '[a](//demo:pw@example.invalid/x) [b](//demo@example.invalid/x) //example.invalid/@team/x?to=a@b'
      )
    ).toBe('[a](//example.invalid/x) [b](//example.invalid/x) //example.invalid/@team/x?to=a@b')
    expect(
      githubText(
        '[log](https://bucket.example.com/run.log?X-Amz-Credential=AK%2F1&X-Amz-Signature=abc123&page=2)'
      )
    ).toBe(
      '[log](https://bucket.example.com/run.log?X-Amz-Credential=[redacted]&X-Amz-Signature=[redacted]&page=2)'
    )
    expect(githubText('https://example.com/cb?state=ok&access_token=abc#top')).toBe(
      'https://example.com/cb?state=ok&access_token=[redacted]#top'
    )
  })

  it('leaves ordinary issue text, branch names and long text whole', () => {
    const text = `## Plan\n\nRename \`task/issue-210\`; see https://github.com/acme/app/pull/7?w=1.\n${'word '.repeat(2000)}`
    expect(githubText(text)).toBe(text)
  })
})

describe('safeRepository', () => {
  it('refuses dot segments, which would make a link point at another page', () => {
    expect(['demo/..', '../x', 'demo/.', './x'].filter(safeRepository)).toEqual([])
    expect(['demo/x.js', 'demo/..x', 'a.b/c'].every(safeRepository)).toBe(true)
  })
})
