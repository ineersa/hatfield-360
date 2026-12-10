import { access, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { isPlainObject } from '../../shared/plain-object'
import { RECENT_CONVERSATION_MS, type RecentConversation } from '../../shared/recent-conversation'
import type { WorkspaceView } from '../../shared/workspace-api'
import type { ProjectWorktrees } from '../../shared/worktree-api'
import { catalogScopes } from './catalog-scopes'

const AGY_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/

type Summary = {
  id: string
  title: string
  preview: string
  /** The folder AGY ran in: the first of its workspaces. */
  cwd: string
  lastModified: number
}

/** AGY writes `2026-12-10 22:52:40.553814074+00:00`, and the zero time when it has none. */
function summaryTime(value: unknown): number {
  if (typeof value !== 'string') return Number.NaN
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?([+-]\d{2}:\d{2}|Z)$/.exec(
    value
  )
  if (!match) return Number.NaN
  const [, day, time, fraction = '0', zone] = match
  const at = Date.parse(`${day}T${time}.${fraction.padEnd(3, '0').slice(0, 3)}${zone}`)
  return at > 0 ? at : Number.NaN
}

function firstWorkspace(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const uris: unknown = JSON.parse(value)
    const first: unknown = Array.isArray(uris) ? uris[0] : undefined
    return typeof first === 'string' && first.startsWith('file://') ? fileURLToPath(first) : null
  } catch {
    return null
  }
}

// node:sqlite only reads synchronously, and a running AGY may hold the file's lock: the query runs
// on a thread of its own so the main process never waits for it. A read-only connection never
// writes, so it can't disturb a running AGY.
const QUERY_THREAD = `
const { parentPort, workerData } = require('node:worker_threads')
const { DatabaseSync } = require('node:sqlite')
const database = new DatabaseSync(workerData.file, { readOnly: true, timeout: 1000 })
try {
  parentPort.postMessage(database.prepare(
    "SELECT conversation_id, title, preview, workspace_uris, last_modified_time, last_user_input_time " +
    "FROM conversation_summaries WHERE parent_conversation_id = '' AND nesting_depth = 0 " +
    "AND (? IS NULL OR conversation_id = ?)"
  ).all(workerData.sessionId, workerData.sessionId))
} finally {
  database.close()
}
`
const QUERY_LIMIT_MS = 10_000

function queryRows(file: string, sessionId: string | null): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const thread = new Worker(QUERY_THREAD, { eval: true, workerData: { file, sessionId } })
    const timer = setTimeout(() => {
      void thread.terminate()
      reject(new Error("AGY's conversation index didn't answer."))
    }, QUERY_LIMIT_MS)
    thread.once('message', (rows: unknown) => {
      clearTimeout(timer)
      resolve(rows)
    })
    thread.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    thread.once('exit', () => {
      clearTimeout(timer)
      reject(new Error("AGY's conversation index couldn't be read."))
    })
  })
}

/** The top-level conversations AGY's summary index lists; its subagents' conversations are left out. */
async function readSummaries(dataDir: string, sessionId?: string): Promise<Summary[]> {
  const rows = await queryRows(join(dataDir, 'conversation_summaries.db'), sessionId ?? null)
  if (!Array.isArray(rows)) return []
  const summaries: Summary[] = []
  for (const row of rows) {
    if (!isPlainObject(row)) continue
    const id = row.conversation_id
    const cwd = firstWorkspace(row.workspace_uris)
    const lastModified = Math.max(
      ...[row.last_modified_time, row.last_user_input_time].map(summaryTime).filter(Number.isFinite)
    )
    if (typeof id !== 'string' || !AGY_ID.test(id) || !cwd || !Number.isFinite(lastModified))
      continue
    summaries.push({
      id,
      title: typeof row.title === 'string' ? row.title : '',
      preview: typeof row.preview === 'string' ? row.preview : '',
      cwd,
      lastModified
    })
  }
  return summaries
}

/** A folder by its own path and, when it is reached through a symlink, by the path AGY records. */
async function scopeAliases(scopes: Map<string, string>): Promise<Map<string, string>> {
  const paths = new Map<string, string>()
  for (const [dir, project] of scopes) {
    paths.set(dir, project)
    const real = await realpath(dir).catch(() => dir)
    if (!paths.has(real)) paths.set(real, project)
  }
  return paths
}

/** AGY conversations started in the workspace's folders, newest first. */
export async function listAgyCatalog(
  folders: WorkspaceView['folders'],
  projects: ProjectWorktrees[],
  dataDir: string,
  now = Date.now(),
  sessionId?: string,
  /** Resuming by ID: Recent's age limit is for the list, not for what can be resumed. */
  anyAge = false
): Promise<RecentConversation[]> {
  const scopes = await scopeAliases(catalogScopes(folders, projects))
  if (scopes.size === 0) return []
  const id = sessionId?.toLowerCase()
  if (id !== undefined && !AGY_ID.test(id)) return []
  // AGY hasn't saved a conversation yet.
  if (
    !(await access(join(dataDir, 'conversation_summaries.db')).then(
      () => true,
      () => false
    ))
  )
    return []
  const entries: RecentConversation[] = []
  for (const summary of await readSummaries(dataDir, id)) {
    const project = scopes.get(summary.cwd)
    if (project === undefined || (!anyAge && summary.lastModified <= now - RECENT_CONVERSATION_MS))
      continue
    entries.push({
      provider: 'agy',
      providerSessionId: summary.id,
      project,
      cwd: summary.cwd,
      title: (summary.title || summary.preview.split('\n')[0] || '').trim() || null,
      branch: null,
      lastModified: summary.lastModified
    })
  }
  return entries.toSorted((a, b) => b.lastModified - a.lastModified)
}
