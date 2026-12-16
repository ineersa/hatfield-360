import { cn } from '@/lib/class-names'

// Written out so the stylesheet build finds each class; the stage hues are left out.
const HUES = [
  'border-icon-teal/60 bg-icon-teal/25',
  'border-icon-sapphire/60 bg-icon-sapphire/25',
  'border-icon-pink/60 bg-icon-pink/25',
  'border-icon-yellow/60 bg-icon-yellow/25',
  'border-icon-lavender/60 bg-icon-lavender/25',
  'border-icon-maroon/60 bg-icon-maroon/25',
  'border-icon-sky/60 bg-icon-sky/25',
  'border-icon-flamingo/60 bg-icon-flamingo/25'
] as const

/** The theme hue of a repository: the same repository always gets the same one. */
function repositoryHue(repository: string): string {
  let hash = 2166136261
  for (const char of repository) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619)
  return HUES[(hash >>> 0) % HUES.length] ?? HUES[0]
}

/**
 * A project's mark: the first letter of its name on its repository's hue, then the name. The letter
 * is in the foreground colour, so it reads in every theme; the hue only tells projects apart.
 */
export function TaskProjectMark({
  repository,
  name,
  large = false,
  className
}: {
  /** The repository id the hue comes from. */
  repository: string
  name: string
  large?: boolean
  className?: string
}): React.JSX.Element {
  const letter = (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? '?').toUpperCase()
  return (
    <span className={cn('flex min-w-0 items-center gap-1.5', className)} title={repository}>
      <span
        aria-hidden
        className={cn(
          'type-hint flex shrink-0 items-center justify-center rounded-component border text-foreground',
          large ? 'size-5' : 'size-4',
          repositoryHue(repository)
        )}
      >
        {letter}
      </span>
      <span className="truncate">{name}</span>
    </span>
  )
}
