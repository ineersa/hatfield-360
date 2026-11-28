import { create } from 'zustand'
import type { RecentCatalog } from '../../../shared/recent-conversation'
import type { WorkspaceView } from '../../../shared/workspace-api'
import { mainErrorMessage } from '@/lib/main-error-message'
import { reportCatalogFailures } from './catalog-failure-notice'

/** What the catalog covers: the workspace's project folders. It reloads when this changes. */
export function recentCatalogScope(folders: WorkspaceView['folders']): string {
  return JSON.stringify(
    folders
      .filter((folder) => folder.kind === 'project')
      .map(({ path, missing }) => [path, missing])
  )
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
    const publish = (result: RecentCatalog): void => {
      if (wanted !== key) return
      set({ catalog: { ...result, key, loading: false } })
      reportCatalogFailures(result.errors)
    }
    const done = window.desktop
      .getRecentConversations(generation)
      .then(publish, (error: unknown) => publish({ ...initial, errors: [mainErrorMessage(error)] }))
      .finally(() => {
        active = undefined
      })
    active = { key, done }
    set({ catalog: initial })
    return done
  }

  return { catalog: null, load }
})
