import type { WorkflowStage } from '../../shared/task-board-api'

const STAGE_ACTION: Record<WorkflowStage, string> = {
  TODO: 'This task is in TODO: implement it and run the required validation.',
  'IN-PROGRESS':
    'This task is IN-PROGRESS: inspect the existing work and current state first, then continue implementation and run the required validation.',
  'CODE-REVIEW':
    'This task is in CODE-REVIEW: review the associated changes against the acceptance criteria and report findings without editing files.',
  DONE: 'This task is DONE: summarize the completed work without changing anything.'
}

/**
 * The fixed first prompt of an agent started from a task on the Tasks board. Only the verified
 * canonical issue URL and the fixed action for its listed stage vary: issue titles, bodies and
 * comments are never included, so the agent reads them with its own access.
 */
export function taskLaunchPrompt(url: string, stage: WorkflowStage): string {
  return [
    `Read task ${url} (including its acceptance criteria and current workflow status) using your own access, and follow the project instructions and task workflow.`,
    STAGE_ACTION[stage],
    'Before acting, verify the task and its current status; if the task cannot be verified or its current state contradicts this request, stop and report instead of proceeding.',
    'Do not merge or release without explicit approval.'
  ].join(' ')
}
