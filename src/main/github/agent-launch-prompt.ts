/** What an agent is asked to work on, as main read it from GitHub for a confirmed account. */
export type LaunchSubject = { host: string; repository: string } & (
  | { kind: 'pull-request' | 'issue'; number: number }
  | { kind: 'security' }
)

/**
 * The fixed first prompt of an agent launched for something on GitHub. Only its link varies:
 * titles, comments and alerts are never in it, as the agent reads them with its own access.
 */
export function launchPrompt(subject: LaunchSubject): string {
  const page = `https://${subject.host}/${subject.repository}`
  if (subject.kind === 'security')
    return `Review the Dependabot alerts at ${page}/security/dependabot and fix the affected dependencies. Run the project’s validation checks.`
  if (subject.kind === 'issue')
    return `Investigate ${page}/issues/${subject.number}, implement the appropriate fix locally, and run the project’s validation checks.`
  return `Review the feedback and failing checks on ${page}/pull/${subject.number}, address the necessary changes locally, and run the project’s validation checks. Before editing, verify that this checkout is on the pull request’s own branch; if it isn’t, stop and ask instead of switching branches.`
}
