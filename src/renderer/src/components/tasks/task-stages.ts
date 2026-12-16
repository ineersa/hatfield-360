import { Activity, Circle, CircleCheck, GitPullRequest, type LucideIcon } from 'lucide-react'
import type { WorkflowStage } from '../../../../shared/task-board-api'

/**
 * How the board shows a stage: its name and glyph, the glyph's colour, the tint of its column, a
 * stronger tint for its count and badge, and the edge of its cards.
 */
export const TASK_STAGES: Record<
  WorkflowStage,
  { label: string; Icon: LucideIcon; glyph: string; surface: string; tint: string; edge: string }
> = {
  TODO: {
    label: 'To do',
    Icon: Circle,
    glyph: 'text-icon-peach',
    surface: 'bg-icon-peach/9',
    tint: 'bg-icon-peach/20',
    edge: 'border-icon-peach/30 hover:border-icon-peach/60'
  },
  'IN-PROGRESS': {
    label: 'In progress',
    Icon: Activity,
    glyph: 'text-icon-blue',
    surface: 'bg-icon-blue/9',
    tint: 'bg-icon-blue/20',
    edge: 'border-icon-blue/30 hover:border-icon-blue/60'
  },
  'CODE-REVIEW': {
    label: 'Code review',
    Icon: GitPullRequest,
    glyph: 'text-icon-mauve',
    surface: 'bg-icon-mauve/9',
    tint: 'bg-icon-mauve/20',
    edge: 'border-icon-mauve/30 hover:border-icon-mauve/60'
  },
  DONE: {
    label: 'Done',
    Icon: CircleCheck,
    glyph: 'text-icon-green',
    surface: 'bg-icon-green/9',
    tint: 'bg-icon-green/20',
    edge: 'border-icon-green/30 hover:border-icon-green/60'
  }
}
