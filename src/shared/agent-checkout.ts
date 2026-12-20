/** A local folder an agent for a repository can start in: its project and working tree. */
export type AgentCheckout = {
  /** The workspace project folder, as agent launches name it. */
  project: string
  /** The folder the agent starts in: the project's own repository folder or one of its working trees. */
  cwd: string
  /** The folder's name. */
  name: string
  /** Its branch, when git lists one. */
  branch: string | null
}
