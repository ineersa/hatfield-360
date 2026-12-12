import { Copy, FileText } from 'lucide-react'
import type { ReactNode } from 'react'
import { mainErrorMessage } from '@/lib/main-error-message'
import { notify } from '@/state/notification-store'
import { PathMenuItems } from '@/components/tree/PathMenuItems'
import { useAfterMenu } from '@/components/tree/use-after-menu'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger
} from '@/components/ui/context-menu'

const copyFailed = (error: unknown): void => {
  notify({ severity: 'error', title: 'Copy Path', body: mainErrorMessage(error) })
}

/** A search result's right-click menu: Open, then the path items of its file. */
export function FileResultMenu({
  path,
  onOpen,
  inWorkspace = true,
  children
}: {
  path: string
  onOpen: () => void
  /** False for a file outside the workspace (a library's symbol): only its path can be copied. */
  inWorkspace?: boolean
  /** The result row; it takes the menu's trigger props. */
  children: ReactNode
}): React.JSX.Element {
  const afterMenu = useAfterMenu()
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={afterMenu.onCloseAutoFocus}>
        <ContextMenuItem onSelect={() => afterMenu.choose(onOpen)}>
          <FileText aria-hidden />
          Open
          <ContextMenuShortcut>Enter</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuSeparator />
        {inWorkspace ? (
          <PathMenuItems path={path} relative />
        ) : (
          <ContextMenuItem
            onSelect={() => void window.desktop.writeTerminalClipboard(path).catch(copyFailed)}
          >
            <Copy aria-hidden />
            Copy Path
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}
