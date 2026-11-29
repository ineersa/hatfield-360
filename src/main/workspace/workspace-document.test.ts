import { describe, expect, it } from 'vitest'
import {
  parseWorkspaceDocument,
  serializeWorkspaceDocument,
  type WorkspaceDocument
} from './workspace-document'

describe('parseWorkspaceDocument', () => {
  it('reads folders from a valid file and round-trips through serialize', () => {
    const document: WorkspaceDocument = {
      version: 1,
      folders: [
        { path: '/home/me/app', kind: 'project' },
        { path: '/home/me/.agents', kind: 'folder' }
      ]
    }
    const text = serializeWorkspaceDocument(document)
    expect(JSON.parse(text)).toEqual(document)
    expect(parseWorkspaceDocument(text)).toEqual({ status: 'ok', document })
  })

  it('reads folders saved without a kind, or with an unknown one, as projects', () => {
    expect(
      parseWorkspaceDocument(
        '{"version":1,"folders":[{"path":"/a"},{"path":"/b","kind":"shared"},{"path":"/c","kind":"folder"}]}'
      )
    ).toEqual({
      status: 'ok',
      document: {
        version: 1,
        folders: [
          { path: '/a', kind: 'project' },
          { path: '/b', kind: 'project' },
          { path: '/c', kind: 'folder' }
        ]
      }
    })
  })

  it('keeps the multi-repo mark only on projects, and only when it is true', () => {
    expect(
      parseWorkspaceDocument(
        '{"version":1,"folders":[{"path":"/a","kind":"project","multiRepo":true},{"path":"/b","kind":"folder","multiRepo":true},{"path":"/c","multiRepo":"yes"}]}'
      )
    ).toEqual({
      status: 'ok',
      document: {
        version: 1,
        folders: [
          { path: '/a', kind: 'project', multiRepo: true },
          { path: '/b', kind: 'folder' },
          { path: '/c', kind: 'project' }
        ]
      }
    })
  })

  it("keeps a folder's exclusions inside it, sorted and once each, dropping any that point elsewhere", () => {
    const excluded = [
      'var/cache/',
      'build',
      'build',
      '../other',
      '/abs',
      'raw\\x',
      '.',
      'x/../..',
      7
    ]
    expect(
      parseWorkspaceDocument(
        JSON.stringify({
          version: 1,
          folders: [
            { path: '/a', kind: 'project', excluded },
            { path: '/b', kind: 'folder', excluded: ['dist'] },
            { path: '/c', excluded: 'build' }
          ]
        })
      )
    ).toEqual({
      status: 'ok',
      document: {
        version: 1,
        folders: [
          { path: '/a', kind: 'project', excluded: ['build', 'raw\\x', 'var/cache'] },
          { path: '/b', kind: 'folder', excluded: ['dist'] },
          { path: '/c', kind: 'project' }
        ]
      }
    })
  })

  it('drops repeated folders, keeping the first', () => {
    const parsed = parseWorkspaceDocument(
      '{"version":1,"folders":[{"path":"/a","kind":"folder"},{"path":"/b"},{"path":"/a"}]}'
    )
    expect(parsed).toEqual({
      status: 'ok',
      document: {
        version: 1,
        folders: [
          { path: '/a', kind: 'folder' },
          { path: '/b', kind: 'project' }
        ]
      }
    })
  })

  it('reports truncated JSON, wrong shapes and bad entries as corrupt', () => {
    expect(parseWorkspaceDocument('{"version":1,"fol')).toEqual({
      status: 'corrupt',
      reason: 'not valid JSON'
    })
    expect(parseWorkspaceDocument('[]')).toEqual({ status: 'corrupt', reason: 'not a JSON object' })
    expect(parseWorkspaceDocument('{"folders":[]}')).toEqual({
      status: 'corrupt',
      reason: 'missing or invalid version'
    })
    expect(parseWorkspaceDocument('{"version":1,"folders":{}}')).toEqual({
      status: 'corrupt',
      reason: 'folders is not a list'
    })
    expect(parseWorkspaceDocument('{"version":1,"folders":[{"path":3}]}')).toEqual({
      status: 'corrupt',
      reason: 'a folder entry has no path'
    })
  })

  it('recognizes a file from a newer app version instead of calling it corrupt', () => {
    expect(parseWorkspaceDocument('{"version":2,"folders":[],"layout":{}}')).toEqual({
      status: 'newer',
      version: 2
    })
  })
})
