const listeners = new Set<(terminalId: string) => void>()

/** Calls `listener` with each terminal whose program ends, whether or not its pane stays open. */
export function onTerminalExit(listener: (terminalId: string) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function noteTerminalExit(terminalId: string): void {
  for (const listener of listeners) listener(terminalId)
}
