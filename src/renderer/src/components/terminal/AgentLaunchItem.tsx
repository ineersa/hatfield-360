import { AgentProviderIcon } from '@/components/icons/AgentProviderIcon'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useSettingsStore } from '@/state/settings-store'
import { useWorktreeStore } from '@/state/worktree-store'
import { AGENT_PROVIDERS, type AgentProvider, type SandboxKey } from '../../../../shared/agent-api'
import { sandboxRoots } from '../../../../shared/agent-sandboxes'

/** A single action until this folder has an alternative to the default launch. */
export function AgentLaunchItem({
  provider,
  project,
  cwd,
  launch,
  disabled,
  suffix = '',
  dropdown = false
}: {
  provider: AgentProvider
  project: string | null
  cwd: string | null
  launch: (sandbox?: SandboxKey) => void
  disabled?: boolean
  suffix?: string
  dropdown?: boolean
}): React.JSX.Element {
  const profiles = useSettingsStore((state) => state.values['agents.sandboxes'])
  const trees = useWorktreeStore((state) => (project ? state.projects[project] : undefined))
  const roots = project && cwd ? sandboxRoots(project, cwd, trees) : []
  const choices = profiles.filter((item) => item.provider === provider && roots.includes(item.root))
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem
  const label = (
    <>
      <AgentProviderIcon provider={provider} className="size-4" />
      Launch {AGENT_PROVIDERS[provider]}
      {suffix}
    </>
  )
  if (!choices.length || disabled)
    return (
      <Item disabled={Boolean(disabled)} onSelect={() => launch()}>
        {label}
      </Item>
    )
  const Sub = dropdown ? DropdownMenuSub : ContextMenuSub
  const Trigger = dropdown ? DropdownMenuSubTrigger : ContextMenuSubTrigger
  const Content = dropdown ? DropdownMenuSubContent : ContextMenuSubContent
  return (
    <Sub>
      <Trigger>{label}</Trigger>
      <Content>
        <Item onSelect={() => launch()}>Default</Item>
        {choices.map(({ root, name }) => (
          <Item
            key={JSON.stringify([root, name])}
            title={root}
            onSelect={() => launch({ root, name })}
          >
            <span className="max-w-80 truncate">
              {name}
              {choices.some((item) => item.name === name && item.root !== root) ? ` · ${root}` : ''}
            </span>
          </Item>
        ))}
      </Content>
    </Sub>
  )
}
