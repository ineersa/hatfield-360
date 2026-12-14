import { create } from 'zustand'
import type { RecentCatalog } from '../../../shared/recent-conversation'
import type { WorkspaceView } from '../../../shared/workspace-api'
import type { ProjectWorktrees } from '../../../shared/worktree-api'
import { mainErrorMessage } from '@/lib/main-error-message'
import { reportCatalogFailures } from './catalog-failure-notice'

/**
 * What the catalog covers: the workspace's project folders and the repositories inside multi-repo
 * ones, never linked worktrees, read for the harnesses main has on (`agents`). It reloads when this
 * changes; `[]` is a workspace without projects.
 */
export function recentCatalogScope(
  folders: WorkspaceView['folders'],
  projects: Record<string, ProjectWorktrees>,
  agents: string
): string {
  const covered = folders
    .filter((folder) => folder.kind === 'project')
    .map(({ path, missing }) => [
      path,
      missing,
      (projects[path]?.repositories ?? []).map((repository) => repository.folder)
    ])
  return covered.length === 0 ? '[]' : JSON.stringify([covered, agents])
}

type CatalogState = {
  catalog: (RecentCatalog & { key: string; loading: boolean }) | null
  load: (generation: number, scope: string) => Promise<void>
}

export const useRecentSessionStore = create<CatalogState>((set, get) => {
  let active: { key: string; done: Promise<void> } | undefined
  let wanted = ''

  function load(generation: number, scope: string): Promise<void> {
    const key = JSON.stringify([generation, scope])
    wanted = key
    if (scope === '[]') {
      set({ catalog: null })
      reportCatalogFailures([])
      return Promise.resolve()
    }
    if (active) {
      if (active.key === key) return active.done
      return active.done.then(async () => {
        if (wanted === key) await load(generation, scope)
      })
    }
    const previous = get().catalog
    const initial = {
      key,
      sessions: previous?.key === key ? previous.sessions : [],
      scopeAliases: previous?.key === key ? previous.scopeAliases : new Map<string, string>(),
      errors: [],
      loading: true
    }
    // Only a catalog main read is notified: a rejected request (a workspace that changed meanwhile) shows inline only.
    const publish = (result: RecentCatalog, read = true): void => {
      if (wanted !== key) return
      set({ catalog: { ...result, key, loading: false } })
      if (read) reportCatalogFailures(result.errors)
    }
    const done = window.desktop
      .getRecentConversations(generation)
      .then(
        (result) => publish(result),
        (error: unknown) => publish({ ...initial, errors: [mainErrorMessage(error)] }, false)
      )
      .finally(() => {
        active = undefined
      })
    active = { key, done }
    set({ catalog: initial })
    return done
  }

  return { catalog: null, load }
})
