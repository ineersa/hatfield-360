import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  detectedWorkflowField,
  pageMismatch,
  parseIssueFieldPage,
  taskWorkflowSettings,
  taskWorkflowSource,
  workflowField,
  type WorkflowField,
  workflowStageOf
} from './task-workflow'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'hatfield-task-workflow-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))

let count = 0
/** A folder whose `.hatfield/settings.yaml` holds `text`. */
function folderWith(text: string): string {
  const folder = join(root, `folder-${++count}`)
  mkdirSync(join(folder, '.hatfield'), { recursive: true })
  writeFileSync(join(folder, '.hatfield', 'settings.yaml'), text)
  return folder
}

const PROJECT = `extensions:
    enabled:
        - Ineersa\\HatfieldExt\\TaskWorkflow\\TaskWorkflowExtension
    settings:
        task_workflow:
            repository: ineersa/hatfield-360
            workflow_field: Hatfield Status
            hooks:
                setup: { script: .hatfield/task-hooks/setup.sh, timeout_seconds: 900 }
`

const workflow = (lines: string) => `extensions:\n  settings:\n    task_workflow:\n${lines}`

describe('taskWorkflowSettings', () => {
  it('reads the project’s repository and custom field over the user’s settings', () => {
    const user =
      'extensions:\n  settings:\n    task_workflow:\n      repository: someone/else\n      merge_method: squash\n'
    expect(taskWorkflowSettings([user, PROJECT])).toEqual({
      host: 'github.com',
      owner: 'ineersa',
      repo: 'hatfield-360',
      field: 'Hatfield Status'
    })
  })

  it('defaults the field to Workflow and keeps a host named in the repository', () => {
    const text =
      'extensions:\n  settings:\n    task_workflow:\n      repository: Acme.GHE.com/team/app\n'
    expect(taskWorkflowSettings([text])).toEqual({
      host: 'acme.ghe.com',
      owner: 'team',
      repo: 'app',
      field: 'Workflow'
    })
  })

  it('has no workflow when no layer configures one, or an empty map replaces the user’s', () => {
    expect(taskWorkflowSettings(['extensions:\n  enabled: []\n', ''])).toBe(null)
    const user = 'extensions:\n  settings:\n    task_workflow:\n      repository: a/b\n'
    expect(taskWorkflowSettings([user, 'extensions:\n  settings: {}\n'])).toBe(null)
  })

  it('never names a host outside GitHub, which would be sent the user’s gh credentials', () => {
    expect(() =>
      taskWorkflowSettings([workflow('      repository: git.example.com/team/app\n')])
    ).toThrow('task_workflow.repository names a host other than github.com or a ghe.com tenant.')
  })

  it('refuses several documents and unknown tags without printing the file’s lines', async () => {
    const warnings: Error[] = []
    const listen = (warning: Error): void => {
      warnings.push(warning)
    }
    process.on('warning', listen)
    try {
      for (const text of [
        `${workflow('      repository: a/b\n')}---\nother: 1\n`,
        workflow('      repository: !secret a/b\n')
      ])
        expect(() => taskWorkflowSettings([text])).toThrow(
          'settings.yaml is not valid YAML, or repeats a key.'
        )
      // yaml.parse would print the file's lines in a warning, emitted on the next tick: one queued after the parse runs after it.
      await new Promise<void>((resolve) => process.nextTick(resolve))
    } finally {
      process.off('warning', listen)
    }
    expect(warnings).toEqual([])
  })

  it('refuses duplicate keys, a malformed repository and a field that is not a name', () => {
    expect(() =>
      taskWorkflowSettings([`${PROJECT}        task_workflow:\n            repository: a/b\n`])
    ).toThrow('settings.yaml is not valid YAML, or repeats a key.')
    expect(() => taskWorkflowSettings([workflow('      repository: just-a-name\n')])).toThrow(
      'task_workflow.repository is not [HOST/]OWNER/REPO.'
    )
    expect(() =>
      taskWorkflowSettings([workflow('      repository: a/b\n      workflow_field: [x]\n')])
    ).toThrow('task_workflow.workflow_field is not a field name.')
  })

  it('refuses a repository or field that looks like a credential, before anything is asked', () => {
    const fakeToken = `ghp_${'Zz9Yy8Xx7W'.repeat(4)}`
    expect(() => taskWorkflowSettings([workflow(`      repository: acme/${fakeToken}\n`)])).toThrow(
      'task_workflow.repository looks like a credential.'
    )
    expect(() =>
      taskWorkflowSettings([
        workflow(`      repository: a/b\n      workflow_field: ${fakeToken}\n`)
      ])
    ).toThrow('task_workflow.workflow_field looks like a credential.')
  })
})

describe('taskWorkflowSource', () => {
  const emptyHome = join(root, 'home')
  mkdirSync(emptyHome)

  it('reads a project folder’s settings file and finds none in a folder without one', async () => {
    await expect(taskWorkflowSource(folderWith(PROJECT), emptyHome)).resolves.toMatchObject({
      repo: 'hatfield-360'
    })
    await expect(taskWorkflowSource(emptyHome, emptyHome)).resolves.toBe(null)
  })

  it('refuses a project’s .hatfield that links elsewhere, and an oversized settings file', async () => {
    const linked = join(root, 'linked')
    mkdirSync(linked)
    symlinkSync(join(folderWith(PROJECT), '.hatfield'), join(linked, '.hatfield'))
    await expect(taskWorkflowSource(linked, emptyHome)).rejects.toThrow(
      ".hatfield is a link; a project's settings are read only inside it."
    )
    const huge = folderWith(`${PROJECT}#${'x'.repeat(300 * 1024)}\n`)
    await expect(taskWorkflowSource(huge, emptyHome)).rejects.toThrow(
      '.hatfield/settings.yaml is larger than 256 KiB.'
    )
  })
})

const option = (id: string, name: string) => ({ id, name })
const STATUS = {
  type: 'IssueFieldSingleSelect',
  id: 'IFSS_status',
  name: 'Hatfield Status',
  options: [
    option('o1', 'TODO'),
    option('o2', 'IN-PROGRESS'),
    option('o3', 'CODE-REVIEW'),
    option('o4', 'DONE'),
    option('o5', 'CANCELLED'),
    option('o6', 'Blocked')
  ]
}
const PRIORITY = {
  ...STATUS,
  id: 'IFSS_priority',
  name: 'Priority',
  options: [option('p1', 'High')]
}

describe('workflowField', () => {
  it('finds the single-select field by its exact name among the repository’s fields', () => {
    expect(workflowField([PRIORITY, STATUS], 'Hatfield Status')).toEqual({
      id: 'IFSS_status',
      name: 'Hatfield Status',
      options: STATUS.options
    })
    expect(workflowField([PRIORITY, STATUS], 'hatfield status')).toEqual({
      problem: 'no-field',
      message: 'No issue field is named hatfield status.'
    })
  })

  it('tells an ambiguous field from one that cannot hold the stages', () => {
    expect(workflowField([STATUS, { ...STATUS, id: 'other' }], 'Hatfield Status')).toEqual({
      problem: 'ambiguous-field',
      message: '2 issue fields are named Hatfield Status.'
    })
    const date = { type: 'IssueFieldDate', id: 'd', name: 'Hatfield Status', options: [] }
    expect(workflowField([date], 'Hatfield Status')).toEqual({
      problem: 'unsupported-field',
      message: 'Hatfield Status is not a single-select field.'
    })
    const partial = { ...STATUS, options: STATUS.options.filter((each) => each.id !== 'o3') }
    expect(workflowField([partial], 'Hatfield Status')).toEqual({
      problem: 'unsupported-field',
      message: 'Hatfield Status has no CODE-REVIEW option.'
    })
  })
})

describe('detectedWorkflowField', () => {
  it('finds the one field that can hold the stages, by no name given', () => {
    const date = { type: 'IssueFieldDate', id: 'd', name: 'Due', options: [] }
    expect(detectedWorkflowField([PRIORITY, date, STATUS], 'acme/app')).toEqual({
      id: 'IFSS_status',
      name: 'Hatfield Status',
      options: STATUS.options
    })
  })

  it('picks none when no field, or more than one, could hold the stages', () => {
    expect(detectedWorkflowField([PRIORITY], 'acme/app')).toMatchObject({ problem: 'no-field' })
    // Two fields that could hold it, under one name or beside one sharing its name: none is chosen.
    for (const fields of [
      [STATUS, { ...STATUS, id: 'twin' }],
      [STATUS, { ...PRIORITY, name: 'Hatfield Status' }]
    ])
      expect(detectedWorkflowField(fields, 'acme/app')).toMatchObject({
        problem: 'ambiguous-field'
      })
    expect(
      detectedWorkflowField([STATUS, { ...STATUS, id: 'IFSS_other', name: 'Stage' }], 'acme/app')
    ).toEqual({
      problem: 'ambiguous-field',
      message:
        'More than one of acme/app’s issue fields can hold the workflow’s stages, or shares a name with one. Name one in a project’s task workflow settings instead.'
    })
  })
})

const page = (nodes: object[]) =>
  JSON.stringify({
    data: {
      viewer: { login: 'ineersa' },
      repository: {
        nameWithOwner: 'ineersa/hatfield-360',
        viewerCanSeeIssueFields: true,
        issueFields: { pageInfo: { hasNextPage: true, endCursor: 'Y3Vyc29yOjEwMA==' }, nodes }
      }
    }
  })
describe('parseIssueFieldPage', () => {
  it('reads a page of fields with the cursor of the next one', () => {
    const priority = { __typename: 'IssueFieldSingleSelect', ...PRIORITY }
    expect(
      parseIssueFieldPage(page([{ __typename: 'IssueFieldDate', id: 'd', name: 'Due' }, priority]))
    ).toEqual({
      viewer: 'ineersa',
      repository: 'ineersa/hatfield-360',
      fields: [
        { type: 'IssueFieldDate', id: 'd', name: 'Due', options: [] },
        {
          type: 'IssueFieldSingleSelect',
          id: 'IFSS_priority',
          name: 'Priority',
          options: [option('p1', 'High')]
        }
      ],
      next: 'Y3Vyc29yOjEwMA=='
    })
    // A field type the query doesn't select has no id: the answer isn't one to trust.
    expect(parseIssueFieldPage(page([{ __typename: 'IssueFieldDate' }, priority]))).toBe(null)
    // A viewer shaped like a credential is never passed on with the fields.
    const credential = page([priority]).replace(
      '"login":"ineersa"',
      '"login":"ghp_abcdefghijklmnopqrstuvwxyz0123456789"'
    )
    expect(credential).toContain('ghp_')
    expect(parseIssueFieldPage(credential)).toBe(null)
    // A managed user's login, as gh and the GitHub view accept it, is read as any other.
    const managed = page([priority]).replace('"login":"ineersa"', '"login":"demo_acme"')
    expect(parseIssueFieldPage(managed)).toMatchObject({ viewer: 'demo_acme' })
  })

  it('says when the account cannot see the repository’s issue fields', () => {
    const answer = {
      data: {
        viewer: { login: 'x' },
        repository: { nameWithOwner: 'a/b', viewerCanSeeIssueFields: false }
      }
    }
    expect(parseIssueFieldPage(JSON.stringify(answer))).toBe('hidden')
  })

  it('refuses a page that doesn’t say the fields are seen, where more are, or holds too many', () => {
    const whole = page([])
    expect(parseIssueFieldPage(whole)).not.toBe(null)
    for (const [said, instead] of [
      ['"viewerCanSeeIssueFields":true,', ''],
      ['"Y3Vyc29yOjEwMA=="', 'null'],
      ['"Y3Vyc29yOjEwMA=="', '""'],
      ['"Y3Vyc29yOjEwMA=="', '"ghp_abcdefghijklmnopqrstuvwxyz0123456789"'],
      ['{"data"', '{"errors":[{"message":"Something went wrong"}],"data"']
    ] as const) {
      expect(whole).toContain(said)
      expect(parseIssueFieldPage(whole.replace(said, instead))).toBe(null)
    }
    const date = { __typename: 'IssueFieldDate', id: 'd', name: 'Due' }
    expect(parseIssueFieldPage(page(Array.from({ length: 100 }, () => date)))).not.toBe(null)
    expect(parseIssueFieldPage(page(Array.from({ length: 101 }, () => date)))).toBe(null)
  })
})

describe('pageMismatch', () => {
  const source = { host: 'github.com', owner: 'Acme', repo: 'App', field: 'Workflow' }

  it('takes only the configured repository, read by one account throughout', () => {
    expect(pageMismatch({ viewer: 'ada', repository: 'acme/app' }, source, null)).toBe(null)
    expect(pageMismatch({ viewer: 'ada', repository: 'acme/app' }, source, 'ada')).toBe(null)
    expect(pageMismatch({ viewer: 'ada', repository: 'acme/renamed' }, source, null)).toMatchObject(
      { problem: 'inaccessible' }
    )
    expect(pageMismatch({ viewer: 'lin', repository: 'acme/app' }, source, 'ada')).toMatchObject({
      problem: 'account-changed'
    })
  })
})

describe('workflowStageOf', () => {
  const field: WorkflowField = { id: STATUS.id, name: STATUS.name, options: STATUS.options }
  const value = (optionId: string, name: string, fieldId = STATUS.id) => ({
    __typename: 'IssueFieldSingleSelectValue',
    name,
    optionId,
    field: { id: fieldId }
  })

  it('reads the stage from the workflow field’s value among the issue’s others', () => {
    const nodes = [value('p1', 'High', 'IFSS_priority'), value('o3', 'CODE-REVIEW')]
    expect(workflowStageOf({ nodes }, field)).toBe('CODE-REVIEW')
    expect(workflowStageOf({ nodes: [value('o5', 'CANCELLED')] }, field)).toBe('CANCELLED')
  })

  it('tells an unset field from an option that is no workflow value or no option of the field', () => {
    expect(workflowStageOf({ nodes: [value('p1', 'High', 'IFSS_priority')] }, field)).toBe(null)
    expect(workflowStageOf({ nodes: [value('o6', 'Blocked')] }, field)).toBe('unknown')
    expect(workflowStageOf({ nodes: [value('zz', 'DONE')] }, field)).toBe('unknown')
  })
})
