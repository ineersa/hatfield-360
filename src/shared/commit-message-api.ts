import type { ChatConfigOption } from './chat-agent-api'

/** Hatfield's model and effort choices for commit messages, or why they couldn't be read. */
export type HatfieldOptionsOutcome =
  | { ok: true; options: ChatConfigOption[] }
  | { ok: false; error: string }

/** A generated commit message, or why there is none: a cancel isn't a failure. */
export type CommitMessageOutcome =
  | { ok: true; message: string }
  | { ok: false; output: string; cancelled?: true }

type CommitMessageRequest = {
  /** The working tree whose checked files the message describes. */
  root: string
  /** The checked files, relative to `root`, as Commit takes them. */
  paths: string[]
  /** Describes the last commit with these changes added, as Amend makes it. */
  amend: boolean
}

export const COMMIT_MESSAGE_CHANNELS = {
  generate: 'commit-message:generate',
  cancel: 'commit-message:cancel',
  hatfieldOptions: 'commit-message:hatfield-options'
} as const

export type CommitMessageApi = {
  /**
   * Starts the agent, has it write a message for the checked files with the model, effort and
   * instructions from Settings, and stops it.
   */
  generateCommitMessage: (request: CommitMessageRequest) => Promise<CommitMessageOutcome>
  /** Stops this window's running generation; it then resolves cancelled. */
  cancelCommitMessage: () => Promise<void>
  /**
   * The models and efforts Hatfield offers, from a short session of its launch profile that is
   * never prompted; the efforts are those of `model` when Hatfield offers it.
   */
  hatfieldCommitMessageOptions: (model: string) => Promise<HatfieldOptionsOutcome>
}
