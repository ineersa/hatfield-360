import { isAbsolute } from 'node:path'
import { isAgentProvider } from '../../shared/agent-api'
import { isPlainObject } from '../../shared/plain-object'
import type { PaneLayout, TerminalLayout } from '../../shared/terminal-workspace-api'
import { pinKey } from '../../shared/pinned-session'
import { isTerminalId } from '../terminal/terminal-request'

function string(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !value.includes('\0')
}

function path(value: unknown): value is string | null {
  return value === null || (string(value, 4096) && isAbsolute(value))
}

function nullableString(value: unknown, limit: number): value is string | null {
  return value === null || string(value, limit)
}

/** Conversation keys (`pinKey`), deduplicated and bounded. */
function sessionKeys(list: unknown): string[] {
  return Array.isArray(list)
    ? [...new Set(list.filter((key): key is string => string(key, 8192)))].slice(0, 256)
    : []
}

export function parseTerminalLayout(
  value: unknown,
  runtime = false,
  salvage = false
): TerminalLayout | null {
  if (!isPlainObject(value) || !Array.isArray(value.tabs) || value.tabs.length > 256) return null
  const panes = new Set<string>()
  let budget = 4096
  function tree(node: unknown, depth: number): PaneLayout | null {
    if (!isPlainObject(node) || depth > 64 || --budget < 0) return null
    if (node.kind === 'pane') {
      if (!isTerminalId(node.id) || panes.has(node.id) || !path(node.cwd)) return null
      panes.add(node.id)
      const leaf: PaneLayout = { kind: 'pane', id: node.id, cwd: node.cwd }
      if (runtime && isTerminalId(node.terminalId)) leaf.terminalId = node.terminalId
      if (node.agent !== undefined) {
        const agent = node.agent
        if (
          !isPlainObject(agent) ||
          !isAgentProvider(agent.provider) ||
          !nullableString(agent.providerSessionId, 128) ||
          !nullableString(agent.title, 1024) ||
          !path(agent.project)
        )
          return null
        leaf.agent = {
          provider: agent.provider,
          providerSessionId: agent.providerSessionId,
          title: agent.title,
          project: agent.project
        }
      }
      return leaf
    }
    if (
      node.kind !== 'split' ||
      (node.direction !== 'vertical' && node.direction !== 'horizontal') ||
      typeof node.ratio !== 'number' ||
      !(node.ratio > 0 && node.ratio < 1)
    )
      return null
    const first = tree(node.first, depth + 1)
    const second = tree(node.second, depth + 1)
    return first && second
      ? { kind: 'split', direction: node.direction, ratio: node.ratio, first, second }
      : salvage
        ? (first ?? second)
        : null
  }
  const tabs: TerminalLayout['tabs'] = []
  const ids = new Set<string>()
  for (const tab of value.tabs) {
    if (
      !isPlainObject(tab) ||
      !isTerminalId(tab.id) ||
      ids.has(tab.id) ||
      !path(tab.cwd) ||
      !string(tab.label, 4096)
    ) {
      if (salvage) continue
      return null
    }
    const previousPanes = new Set(panes)
    const layout = tree(tab.layout, 0)
    if (!layout) {
      if (salvage) continue
      return null
    }
    ids.add(tab.id)
    tabs.push({
      id: tab.id,
      cwd: tab.cwd,
      label: tab.label,
      layout,
      activePane:
        isTerminalId(tab.activePane) &&
        panes.has(tab.activePane) &&
        !previousPanes.has(tab.activePane)
          ? tab.activePane
          : null
    })
  }
  const legacy = legacyPinKeys(tabs)
  const pinned = sessionKeys(value.pinned).map((key) => legacy.get(key) ?? key)
  const muted = sessionKeys(value.muted).map((key) => legacy.get(key) ?? key)
  return {
    tabs,
    activeTabId:
      isTerminalId(value.activeTabId) && ids.has(value.activeTabId)
        ? value.activeTabId
        : (tabs[0]?.id ?? null),
    ...(pinned.length ? { pinned } : {}),
    ...(muted.length ? { muted } : {})
  }
}

/**
 * Pins and mutes saved before Hatfield's were scoped by folder named its project instead: each
 * saved pane's old key, to its key now.
 */
function legacyPinKeys(tabs: TerminalLayout['tabs']): Map<string, string> {
  const keys = new Map<string, string>()
  const visit = (node: PaneLayout): void => {
    if (node.kind === 'split') {
      visit(node.first)
      visit(node.second)
      return
    }
    const agent = node.agent
    if (agent?.provider !== 'hatfield' || !agent.providerSessionId) return
    const key = pinKey({ ...agent, cwd: node.cwd })
    if (key) keys.set(JSON.stringify(['hatfield', agent.providerSessionId, agent.project]), key)
  }
  for (const tab of tabs) visit(tab.layout)
  return keys
}
