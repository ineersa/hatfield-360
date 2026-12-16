import type { TaskSourceProblem } from '../../../../shared/task-board-api'

/** What to do about a repository whose tasks couldn't be read. */
export const RECOVERY: Record<TaskSourceProblem, string> = {
  'no-gh': 'Install the GitHub CLI, then refresh.',
  'signed-out': 'Run gh auth login in a terminal, then refresh.',
  inaccessible: 'Check that the signed-in gh account can read the repository.',
  'no-field': 'Check task_workflow.workflow_field in the project’s .hatfield/settings.yaml.',
  'ambiguous-field': 'Give the workflow field a name no other issue field has.',
  'unsupported-field':
    'The field must be single-select with TODO, IN-PROGRESS, CODE-REVIEW and DONE options.',
  unavailable: 'Refresh to try again.',
  'account-changed': 'Refresh to read them for the signed-in account.',
  failed: 'Refresh to try again.'
}
