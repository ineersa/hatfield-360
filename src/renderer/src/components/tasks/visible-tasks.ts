import {
  type Task,
  type TaskRepository,
  WORKFLOW_STAGES,
  type WorkflowStage
} from '../../../../shared/task-board-api'

/** A task with the repository it belongs to: numbers repeat across repositories. */
export type BoardTask = { key: string; repository: string; task: Task }

/**
 * Which repositories the board shows: those the workspace's projects name, those and the ones
 * pinned in the GitHub view, or one of them.
 */
export type TaskScope =
  | { kind: 'workspace' }
  | { kind: 'tracked' }
  | { kind: 'repository'; id: string }

export type TaskFilter = { scope: TaskScope; query: string; hideDone: boolean }

/** Whether the board shows the repository's tasks in the scope. */
export const inTaskScope = (
  repository: Pick<TaskRepository, 'id' | 'projects'>,
  scope: TaskScope
): boolean =>
  scope.kind === 'tracked' ||
  (scope.kind === 'workspace' ? repository.projects.length > 0 : scope.id === repository.id)

/** A task's key on the board: numbers repeat across repositories. */
export const taskKey = (repository: string, number: number): string => `${repository}#${number}`

/** The stages the board shows: Done goes when hidden. */
export const shownStages = (hideDone: boolean): readonly WorkflowStage[] =>
  hideDone ? WORKFLOW_STAGES.filter((stage) => stage !== 'DONE') : WORKFLOW_STAGES

/**
 * A repository's tasks of the stage that match the query by title, number (`12` or `#12`) or
 * project name; most recently updated first.
 */
function matching(
  repository: Extract<TaskRepository, { status: 'listed' }>,
  stage: WorkflowStage,
  query: string
): BoardTask[] {
  const words = query.trim().toLowerCase()
  const number = /^#?(\d+)$/.exec(words)?.[1]
  const inProject = [repository.name, ...repository.projects].some((name) =>
    name.toLowerCase().includes(words)
  )
  return repository.stages[stage].tasks
    .filter(
      (task) =>
        words === '' ||
        inProject ||
        task.title.toLowerCase().includes(words) ||
        (number !== undefined && String(task.number).startsWith(number))
    )
    .map((task) => ({ key: taskKey(repository.id, task.number), repository: repository.id, task }))
}

const newestFirst = (a: BoardTask, b: BoardTask): number =>
  Date.parse(b.task.updatedAt) - Date.parse(a.task.updatedAt)

/** The tasks to show for each repository in scope and each shown stage, filtered and in board order. */
export function visibleTasks(
  repositories: readonly TaskRepository[],
  filter: TaskFilter
): { repository: string; stages: Map<WorkflowStage, BoardTask[]> }[] {
  return repositories.flatMap((repository) =>
    repository.status === 'listed' && inTaskScope(repository, filter.scope)
      ? [
          {
            repository: repository.id,
            stages: new Map(
              shownStages(filter.hideDone).map((stage) => [
                stage,
                matching(repository, stage, filter.query)
              ])
            )
          }
        ]
      : []
  )
}

/** Every repository's tasks of a stage together, most recently updated first. */
export const stageTasks = (
  visible: ReturnType<typeof visibleTasks>,
  stage: WorkflowStage
): BoardTask[] => visible.flatMap((each) => each.stages.get(stage) ?? []).toSorted(newestFirst)
