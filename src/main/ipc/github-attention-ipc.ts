import { GITHUB_ATTENTION_CHANNELS } from '../../shared/github-attention-api'
import { readAttention, refreshAttention, triageAttention } from '../github/attention-store'
import { handleTrusted } from './trusted-ipc'

/** An unexpected failure is reported in fixed words: its own message could quote paths or content. */
const fixedFailure =
  <T>(work: () => Promise<T>, message: string): (() => Promise<T>) =>
  () =>
    work().catch(() => {
      throw new Error(message)
    })

export function registerGitHubAttentionIpc(): void {
  handleTrusted(
    GITHUB_ATTENTION_CHANNELS.read,
    fixedFailure(readAttention, 'The pull requests couldn’t be read.')
  )
  handleTrusted(
    GITHUB_ATTENTION_CHANNELS.refresh,
    fixedFailure(refreshAttention, 'The pull requests couldn’t be read.')
  )
  handleTrusted(GITHUB_ATTENTION_CHANNELS.triage, (_event, request) =>
    fixedFailure(() => triageAttention(request), 'The pull request couldn’t be set aside.')()
  )
}
