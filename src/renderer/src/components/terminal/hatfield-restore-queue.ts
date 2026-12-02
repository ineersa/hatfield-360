import { useSettingsStore } from '@/state/settings-store'

type Turn = { first: boolean; go: (done: () => void) => void; onWait: () => void; told: boolean }

const waiting: Turn[] = []
let busy = false

function next(): void {
  if (busy) return
  const index = waiting.findIndex((turn) => turn.first)
  const [turn] = waiting.splice(Math.max(index, 0), 1)
  if (!turn) return
  busy = true
  let released = false
  turn.go(() => {
    if (released) return
    released = true
    const gap = useSettingsStore.getState().values['agents.hatfieldRestoreDelaySeconds'] * 1000
    setTimeout(() => {
      busy = false
      next()
    }, gap)
  })
  for (const rest of waiting) {
    if (rest.told) continue
    rest.told = true
    rest.onWait()
  }
}

/**
 * Resolves when a restored Hatfield session may start, with `done` to call once its launch has
 * settled: one at a time, the Settings gap apart, so a restart doesn't start them all at once. The
 * active tab's go first; `onWait` runs once if another goes ahead. Rejects once `signal` aborts.
 */
export function hatfieldRestoreTurn(
  first: boolean,
  signal: AbortSignal,
  onWait: () => void
): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const turn: Turn = {
      first,
      onWait,
      told: false,
      go: (done) => {
        signal.removeEventListener('abort', abandon)
        resolve(done)
      }
    }
    function abandon(): void {
      const index = waiting.indexOf(turn)
      if (index !== -1) waiting.splice(index, 1)
      reject(new Error('The pane closed before its session was restored.'))
    }
    if (signal.aborted) {
      abandon()
      return
    }
    signal.addEventListener('abort', abandon, { once: true })
    waiting.push(turn)
    // A task later, so every pane restored in the same frame is queued before the first one starts.
    setTimeout(next, 0)
  })
}
