import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  PROJECTS_UNAVAILABLE,
  restoredProjects,
  TASK_PROJECT_LIMIT,
  TASK_PROJECTS_FILE,
  taskProjectStore
} from './task-project-store'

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
    // Written before pins existed: nothing to take.
    { host: 'github.com', login: 'lin', ...SHAPE },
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
    },
    // A login shaped like a credential is never kept.
    {
      host: 'github.com',
      login: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      ...SHAPE,
      pins: [{ repository: 'x/y', field: 'Workflow' }]
    }
  ]
})

/** The GitHub view's file with one account entry as given, beside a well-formed one. */
const attentionWith = (entry: unknown, version: unknown = 1): string =>
  JSON.stringify({
    version,
    accounts: [{ ...ADA, ...SHAPE, pins: [{ repository: 'acme/app', field: 'Workflow' }] }, entry]
  })

/** A projects file as this app writes it, holding `accounts`. */
const savedFile = (accounts: unknown[]): string =>
  JSON.stringify({ version: 1, legacyPins: 'imported', accounts })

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
    // Written whole, private from the start: nothing else is left beside it.
    expect(readdirSync(folder).toSorted()).toEqual(['github-attention.json', TASK_PROJECTS_FILE])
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
        accounts: [{ ...ADA, ...SHAPE, pins: [{ repository: 'acme/new', field: 'Workflow' }] }]
      })
    )
    // As after a restart.
    const again = taskProjectStore(() => folder)
    await again.migrated()
    expect(await again.projects(ADA)).toEqual([])
    expect(names(await again.projects(LIN))).toEqual(['team/api:imported'])
  })

  it('keeps a removal and its Undo across restarts, and refuses an Undo it can’t carry out', async () => {
    const folder = userData(ATTENTION)
    const app = { owner: 'acme', repo: 'app', field: 'Workflow', origin: 'imported' as const }
    await taskProjectStore(() => folder).change(LIN, () => null)
    await taskProjectStore(() => folder).change(ADA, (projects) =>
      projects.filter((each) => each.repo !== 'app')
    )
    expect(await taskProjectStore(() => folder).projects(ADA)).toEqual([])
    // Put back as it was, imported, and only for its own account.
    await taskProjectStore(() => folder).change(ADA, (projects) => {
      const restored = restoredProjects(projects, app)
      return Array.isArray(restored) ? restored : null
    })
    const after = taskProjectStore(() => folder)
    expect(await after.projects(ADA)).toEqual([app])
    expect(names(await after.projects(LIN))).toEqual(['team/api:imported'])
    // Back already, or the account full meanwhile: no success.
    expect(restoredProjects([app], { ...app, repo: 'APP' })).toEqual({
      refused: 'It is in Tasks again already.'
    })
    const full = Array.from({ length: TASK_PROJECT_LIMIT }, (_, index) => ({
      ...app,
      repo: `r${index}`
    }))
    expect(restoredProjects(full, app)).toEqual({
      refused: `At most ${TASK_PROJECT_LIMIT} projects can be added for one account.`
    })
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

  it('refuses a projects file naming one account, or one repository of it, twice', async () => {
    const app = { owner: 'acme', repo: 'app', field: 'Workflow', origin: 'added' }
    for (const text of [
      savedFile([
        { ...ADA, projects: [app] },
        { ...ADA, projects: [] }
      ]),
      savedFile([{ ...ADA, projects: [app, { ...app, repo: 'APP', origin: 'imported' }] }])
    ]) {
      const folder = userData(ATTENTION)
      writeFileSync(join(folder, TASK_PROJECTS_FILE), text)
      const store = taskProjectStore(() => folder)
      await expect(store.projects(ADA)).rejects.toThrow(PROJECTS_UNAVAILABLE)
      await expect(store.change(ADA, () => [])).rejects.toThrow(PROJECTS_UNAVAILABLE)
      expect(readFileSync(join(folder, TASK_PROJECTS_FILE), 'utf8')).toBe(text)
    }
    // Each account once, each with its own projects, is as written.
    const folder = userData(ATTENTION)
    writeFileSync(
      join(folder, TASK_PROJECTS_FILE),
      savedFile([
        { ...ADA, projects: [app] },
        { ...LIN, projects: [app] }
      ])
    )
    expect(names(await taskProjectStore(() => folder).projects(LIN))).toEqual(['acme/app:added'])
  })

  it('refuses an empty or cut-short projects file, never importing again over it', async () => {
    for (const text of ['', '{"version":1,"legacyPins":"imported","accounts":[']) {
      const folder = userData(ATTENTION)
      writeFileSync(join(folder, TASK_PROJECTS_FILE), text)
      const store = taskProjectStore(() => folder)
      await expect(store.projects(ADA)).rejects.toThrow(PROJECTS_UNAVAILABLE)
      await expect(store.change(ADA, () => [])).rejects.toThrow(PROJECTS_UNAVAILABLE)
      expect(readFileSync(join(folder, TASK_PROJECTS_FILE), 'utf8')).toBe(text)
    }
  })

  it('imports nothing from an empty GitHub view’s file, its own failed first write', async () => {
    const empty = userData('')
    await taskProjectStore(() => empty).migrated()
    expect(JSON.parse(readFileSync(join(empty, TASK_PROJECTS_FILE), 'utf8'))).toEqual({
      version: 1,
      legacyPins: 'imported',
      accounts: []
    })
  })

  it('never imports the pins of an account whose tracking is saved beside them', async () => {
    // As this version writes it after a restore, an older copy's pins left beside the tracking.
    const mixed = attentionWith({
      ...LIN,
      ...SHAPE,
      pins: [{ repository: 'team/api', field: 'Stage' }],
      tracked: [],
      stopped: ['team/api']
    })
    const folder = userData(mixed)
    const store = taskProjectStore(() => folder)
    expect(names(await store.projects(ADA))).toEqual(['acme/app:imported'])
    expect(await store.projects(LIN)).toEqual([])
    // Half of it, or tracking not as written, could hide anything: nothing is taken.
    for (const tracking of [
      { stopped: ['team/api'] },
      { tracked: 'team/api', stopped: [] },
      { tracked: [], stopped: ['team/..'] }
    ]) {
      const damaged = userData(attentionWith({ ...LIN, ...SHAPE, ...tracking }))
      await expect(taskProjectStore(() => damaged).migrated()).rejects.toThrow(PROJECTS_UNAVAILABLE)
    }
    // The same account again, tracking or not, is still refused.
    const twice = userData(attentionWith({ ...ADA, ...SHAPE, tracked: [], stopped: [] }))
    await expect(taskProjectStore(() => twice).migrated()).rejects.toThrow(PROJECTS_UNAVAILABLE)
  })

  it('takes nothing as imported from a GitHub view’s file whose damage could hide a pin', async () => {
    const damaged = [
      // Another version, or none.
      attentionWith({ ...LIN, ...SHAPE }, 2),
      JSON.stringify({
        accounts: [{ ...ADA, ...SHAPE, pins: [{ repository: 'acme/app', field: 'Workflow' }] }]
      }),
      // An entry the GitHub view would drop (no pages), holding a pin with a field.
      attentionWith({ ...LIN, triage: {}, pins: [{ repository: 'team/api', field: 'Stage' }] }),
      // Pins not in the form it writes them.
      attentionWith({ ...LIN, ...SHAPE, pins: { repository: 'team/api', field: 'Stage' } }),
      attentionWith({ ...LIN, ...SHAPE, pins: ['team/api'] }),
      attentionWith({ ...LIN, ...SHAPE, pins: [{ repository: 'team/api', field: 7 }] }),
      attentionWith('github.com lin'),
      // The same account again, as the GitHub view keeps it: it reads the later, pinless entry.
      attentionWith({ ...ADA, ...SHAPE }),
      attentionWith({ ...ADA, ...SHAPE, pins: [{ repository: 'acme/other', field: 'Workflow' }] })
    ]
    for (const text of damaged) {
      const folder = userData(text)
      await expect(taskProjectStore(() => folder).migrated()).rejects.toThrow(PROJECTS_UNAVAILABLE)
      expect(readdirSync(folder)).toEqual(['github-attention.json'])
      expect(readFileSync(join(folder, 'github-attention.json'), 'utf8')).toBe(text)
    }
    // Damage with nothing for Tasks in it, or an identity never kept, still lets the rest import.
    for (const entry of [
      { ...LIN, triage: {}, pins: [{ repository: 'team/api', field: null }] },
      {
        host: 'gitlab.com',
        login: 'lin',
        triage: {},
        pins: [{ repository: 'x/y', field: 'Stage' }]
      }
    ]) {
      const folder = userData(attentionWith(entry))
      expect(names(await taskProjectStore(() => folder).projects(ADA))).toEqual([
        'acme/app:imported'
      ])
    }
  })
})
