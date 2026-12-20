import { describe, expect, it } from 'vitest'
import { parseSuggestionPage } from './task-repository-suggestions'

const page = (
  nodes: unknown[],
  extra: { login?: string; pageInfo?: object; errors?: unknown[] } = {}
) =>
  JSON.stringify({
    data: {
      viewer: {
        login: extra.login ?? 'ada',
        repositories: { pageInfo: extra.pageInfo ?? { hasNextPage: false, endCursor: null }, nodes }
      }
    },
    ...(extra.errors ? { errors: extra.errors } : {})
  })

describe('parseSuggestionPage', () => {
  it('reads the names of a page in order, with whose they are and where the next one starts', () => {
    expect(
      parseSuggestionPage(
        page([{ nameWithOwner: 'ada/site' }, { nameWithOwner: 'Acme/App' }], {
          pageInfo: { hasNextPage: true, endCursor: 'Y3Vyc29yOjEwMA==' }
        })
      )
    ).toEqual({
      viewer: 'ada',
      names: ['ada/site', 'Acme/App'],
      next: 'Y3Vyc29yOjEwMA==',
      partial: false
    })
  })

  it('says a page is partial when GitHub held repositories back or a name can’t be shown', () => {
    const saml = [{ type: 'FORBIDDEN', path: ['viewer', 'repositories', 'nodes', 1] }]
    expect(
      parseSuggestionPage(page([{ nameWithOwner: 'ada/site' }, null], { errors: saml }))
    ).toMatchObject({ names: ['ada/site'], partial: true })
    const credential = { nameWithOwner: 'ada/ghp_abcdefghijklmnopqrstuvwxyz0123456789' }
    expect(parseSuggestionPage(page([credential]))).toMatchObject({ names: [], partial: true })
  })

  it('refuses an answer of no account, or one cut short without saying where it goes on', () => {
    expect(parseSuggestionPage('HTTP 502')).toBeNull()
    expect(parseSuggestionPage('{"data":{"viewer":null}}')).toBeNull()
    expect(
      parseSuggestionPage(page([], { login: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789' }))
    ).toBeNull()
    expect(
      parseSuggestionPage(page([], { pageInfo: { hasNextPage: true, endCursor: null } }))
    ).toBeNull()
  })
})
