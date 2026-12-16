import { cn } from '@/lib/class-names'

/** A status banner in the GitHub view, by tone. */
export function Notice({
  tone,
  children
}: {
  tone: 'info' | 'warning' | 'error'
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role="status"
      className={cn(
        'flex flex-col gap-2 rounded-banner border px-3 py-2',
        tone === 'info' && 'border-info-border bg-info-background',
        tone === 'warning' && 'border-warning-border bg-warning-background',
        tone === 'error' && 'border-error-border bg-error-background'
      )}
    >
      {children}
    </div>
  )
}
