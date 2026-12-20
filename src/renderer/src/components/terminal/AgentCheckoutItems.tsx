import { useRef, useState } from 'react'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { useEnabledAgentProviders } from '@/state/settings-store'
import type { AgentCheckout } from '../../../../shared/agent-checkout'
import type { AgentProvider, SandboxKey } from '../../../../shared/agent-api'
import { tabLabels } from '../editor/editor-tab-labels'
import { AgentLaunchItem } from './AgentLaunchItem'

type Found<T> = { generation: number; checkouts: T[] }
type Checkouts<T> = { status: 'reading' } | { status: 'failed' } | ({ status: 'read' } & Found<T>)

/** Where an agent can start, looked up by `read`, each time the menu that offers it opens. */
export function useAgentCheckouts<T extends AgentCheckout>(
  find: () => Promise<Found<T>>
): { checkouts: Checkouts<T>; read: () => void } {
  const [checkouts, setCheckouts] = useState<Checkouts<T>>({ status: 'reading' })
  const latest = useRef(0)
  const read = (): void => {
    const mine = ++latest.current
    // Closed and opened again meanwhile: only the latest opening's answer is its choices.
    const show = (answer: Checkouts<T>): void => {
      if (mine === latest.current) setCheckouts(answer)
    }
    show({ status: 'reading' })
    find()
      .then((found) => show({ status: 'read', ...found }))
      .catch(() => show({ status: 'failed' }))
  }
  return { checkouts, read }
}

/** A menu's choice of checkout and enabled agent, or why there is none to choose. */
export function AgentCheckoutItems<T extends AgentCheckout>({
  checkouts,
  reading,
  none,
  note,
  launch,
  dropdown = false
}: {
  checkouts: Checkouts<T>
  /** What it says while it looks, and when no folder matches. */
  reading: string
  none: string
  /** Under the checkout's name. */
  note: (checkout: T) => string | null
  launch: (
    provider: AgentProvider,
    checkout: T,
    generation: number,
    sandbox: SandboxKey | undefined
  ) => void
  dropdown?: boolean
}): React.JSX.Element {
  const providers = useEnabledAgentProviders()
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem
  const Separator = dropdown ? DropdownMenuSeparator : ContextMenuSeparator
  if (providers.length === 0) return <Item disabled>No agent is turned on in Settings</Item>
  if (checkouts.status === 'reading')
    return (
      <Item disabled>
        <Spinner aria-hidden />
        {reading}
      </Item>
    )
  if (checkouts.status === 'failed')
    return <Item disabled>The workspace’s projects couldn’t be read</Item>
  if (checkouts.checkouts.length === 0) return <Item disabled>{none}</Item>
  // Folders of the same name show the parent folders that tell them apart, as terminal tabs do.
  const labels = tabLabels(checkouts.checkouts.map(({ cwd }) => cwd))
  return (
    <>
      {checkouts.checkouts.map((checkout, index) => {
        const folder = labels.get(checkout.cwd)?.folder
        const label = folder ? `${checkout.name} · ${folder}` : checkout.name
        const under = note(checkout)
        return (
          <div key={checkout.cwd} role="group" aria-label={label}>
            {index > 0 ? <Separator /> : null}
            <div className="type-body flex flex-col px-2 py-1.5" title={checkout.cwd}>
              <span className="truncate">{label}</span>
              {under === null ? null : <span className="type-hint truncate">{under}</span>}
            </div>
            {providers.map((provider) => (
              <AgentLaunchItem
                dropdown={dropdown}
                key={provider}
                provider={provider}
                cwd={checkout.cwd}
                project={checkout.project}
                suffix={` in ${label}`}
                launch={(sandbox) => launch(provider, checkout, checkouts.generation, sandbox)}
              />
            ))}
          </div>
        )
      })}
    </>
  )
}
