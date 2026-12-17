import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { PROJECTS_UNAVAILABLE, TASK_PROJECTS_FILE, taskProjectStore } from './task-project-store'

const root = mkdtempSync(join(tmpdir(), 'hatfield-task-projects-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

let count = 0
/** A fresh user data folder, with the GitHub view's file holding `attention` when given. */
function userData(attention?: string): string {
  const folder = join(root, `user-data-${++count}`)
  mkdirSync(folder)
  if (attention !== undefined) writeFileSync(join(folder, 'github-attention.json'), attention)
  return folder
}

const ADA = { host: 'github.com', login: 'ada' }
const LIN = { host: 'acme.ghe.com', login: 'lin' }

const SHAPE = { syncedAt: null, pages: [], triage: {} }

/** The GitHub view's file as an earlier version wrote it: other state beside each account's pins. */
const ATTENTION = JSON.stringify({
  version: 1,
  accounts: [
    {
      ...ADA,
      syncedAt: null,
      pages: [],
      triage: {},
      pins: [
        { repository: 'acme/app', field: 'Workflow' },
        // Tracked for incoming issues only: no workflow field, so never a Tasks project.
        { repository: 'acme/issues-only', field: null },
        { repository: 'acme/APP', field: 'Workflow' },
        { repository: 'acme/odd', field: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789' }
      ]
    },
    {
      ...LIN,
      syncedAt: null,
      pages: [],
      triage: {},
      pins: [{ repository: 'team/api', field: 'Stage' }]
    },
    // Damaged as the GitHub view reads it (no pages): it shows none of its pins, so none is taken.
    {
      host: 'github.com',
      login: 'lin',
      triage: {},
      pins: [{ repository: 'x/y', field: 'Workflow' }]
    },
    // Neither a host this app reads nor a login: nothing of it is taken.
    {
      host: 'gitlab.com',
      login: 'ada',
      ...SHAPE,
      pins: [{ repository: 'x/y', field: 'Workflow' }]
    },
    {
      host: 'github.com',
      login: '../ada',
      ...SHAPE,
      pins: [{ repository: 'x/y', field: 'Workflow' }]
    }
  ]
})

const names = (projects: readonly { owner: string; repo: string; origin: string }[]) =>
  projects.map((each) => `${each.owner}/${each.repo}:${each.origin}`)

describe('taskProjectStore', () => {
  it('imports each account’s pins with a workflow field once, leaving the GitHub view’s file as it was', async () => {
    const folder = userData(ATTENTION)
    const store = taskProjectStore(() => folder)
    expect(names(await store.projects(ADA))).toEqual(['acme/app:imported'])
    expect(await store.projects(LIN)).toEqual([
      { owner: 'team', repo: 'api', field: 'Stage', origin: 'imported' }
    ])
    expect(await store.projects({ host: 'github.com', login: 'lin' })).toEqual([])
    expect(readFileSync(join(folder, 'github-attention.json'), 'utf8')).toBe(ATTENTION)
    expect(statSync(join(folder, TASK_PROJECTS_FILE)).mode & 0o777).toBe(0o600)
  })

  it('never imports again: a removed project stays removed, and later pins never become projects', async () => {
    const folder = userData(ATTENTION)
    const first = taskProjectStore(() => folder)
    await first.change(ADA, (projects) => projects.filter((each) => each.repo !== 'app'))
    // The GitHub view pins another repository with a field afterwards.
    writeFileSync(
      join(folder, 'github-attention.json'),
      JSON.stringify({
        version: 1,
        accounts: [{ ...ADA, pins: [{ repository: 'acme/new', field: 'Workflow' }] }]
      })
    )
    // As after a restart.
    const again = taskProjectStore(() => folder)
    await again.migrated()
    expect(await again.projects(ADA)).toEqual([])
    expect(names(await again.projects(LIN))).toEqual(['team/api:imported'])
  })

  it('sets up with nothing to import when the GitHub view never wrote its file', async () => {
    const folder = userData()
    const store = taskProjectStore(() => folder)
    await store.change(ADA, (projects) => [
      ...projects,
      { owner: 'acme', repo: 'app', field: 'Workflow', origin: 'added' }
    ])
    expect(names(await taskProjectStore(() => folder).projects(ADA))).toEqual(['acme/app:added'])
  })

  it('fails closed on an unreadable GitHub view’s file, writing nothing, and tries again later', async () => {
    const folder = userData('{"version":1,"accounts":[{"host":"github.com"')
    const store = taskProjectStore(() => folder)
    await expect(store.migrated()).rejects.toThrow(PROJECTS_UNAVAILABLE)
    await expect(store.projects(ADA)).rejects.toThrow(PROJECTS_UNAVAILABLE)
    await expect(store.change(ADA, () => [])).rejects.toThrow(PROJECTS_UNAVAILABLE)
    expect(() => statSync(join(folder, TASK_PROJECTS_FILE))).toThrow('ENOENT')
    writeFileSync(join(folder, 'github-attention.json'), ATTENTION)
    expect(names(await store.projects(ADA))).toEqual(['acme/app:imported'])
  })

  it('leaves a damaged projects file as it is, and changes nothing until it is readable', async () => {
    const folder = userData(ATTENTION)
    const damaged = JSON.stringify({
      version: 1,
      legacyPins: 'imported',
      accounts: [{ ...ADA, projects: [{ owner: 'acme', repo: 'app', field: '', origin: 'added' }] }]
    })
    writeFileSync(join(folder, TASK_PROJECTS_FILE), damaged)
    const store = taskProjectStore(() => folder)
    await expect(store.migrated()).rejects.toThrow(PROJECTS_UNAVAILABLE)
    await expect(store.change(ADA, () => [])).rejects.toThrow(PROJECTS_UNAVAILABLE)
    expect(readFileSync(join(folder, TASK_PROJECTS_FILE), 'utf8')).toBe(damaged)
  })

  it('takes the empty files a failed first write leaves as holding nothing yet', async () => {
    const folder = userData(ATTENTION)
    writeFileSync(join(folder, TASK_PROJECTS_FILE), '')
    expect(names(await taskProjectStore(() => folder).projects(ADA))).toEqual(['acme/app:imported'])
    const empty = userData('')
    await taskProjectStore(() => empty).migrated()
    expect(JSON.parse(readFileSync(join(empty, TASK_PROJECTS_FILE), 'utf8'))).toEqual({
      version: 1,
      legacyPins: 'imported',
      accounts: []
    })
  })
})
