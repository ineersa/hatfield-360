import { Activity, Circle, CircleCheck, GitPullRequest, type LucideIcon } from 'lucide-react'
import type { WorkflowStage } from '../../../../shared/task-board-api'

/** How the board shows a stage: its name, glyph, glyph colour and the tint of its surface. */
export const TASK_STAGES: Record<
  WorkflowStage,
  { label: string; Icon: LucideIcon; glyph: string; surface: string }
> = {
  TODO: {
    label: 'To do',
    Icon: Circle,
    glyph: 'text-muted-foreground',
    surface: 'bg-muted-foreground/6'
  },
  'IN-PROGRESS': {
    label: 'In progress',
    Icon: Activity,
    glyph: 'text-icon-blue',
    surface: 'bg-icon-blue/8'
  },
  'CODE-REVIEW': {
    label: 'Code review',
    Icon: GitPullRequest,
    glyph: 'text-icon-mauve',
    surface: 'bg-icon-mauve/8'
  },
  DONE: {
    label: 'Done',
    Icon: CircleCheck,
    glyph: 'text-icon-green',
    surface: 'bg-icon-green/7'
  }
}
