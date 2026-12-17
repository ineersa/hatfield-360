import { GITHUB_ATTENTION_CHANNELS } from '../../shared/github-attention-api'
import {
  changeTracking,
  changeVisibility,
  forgetAuthoredIssues,
  readAttention,
  readAuthoredIssues,
  readIssueDetails,
  refreshAttention,
  triageAttention
} from '../github/attention-store'
import { onFeatureOff, whileFeatureOn } from '../settings/feature-switch'
import { handleTrusted } from './trusted-ipc'

/**
 * Refused while GitHub is off. An unexpected failure is reported in fixed words: its own message
 * could quote paths or content.
 */
const fixedFailure =
  <T>(work: () => Promise<T>, message: string): (() => Promise<T>) =>
  () =>
    whileFeatureOn('github', () =>
      work().catch(() => {
        throw new Error(message)
      })
    )

export function registerGitHubAttentionIpc(): void {
  // The user's own issues are kept only while GitHub is on and Created by me is open.
  onFeatureOff('github', forgetAuthoredIssues)
  handleTrusted(
    GITHUB_ATTENTION_CHANNELS.read,
    fixedFailure(readAttention, 'The pull requests couldn’t be read.')
  )
  handleTrusted(
    GITHUB_ATTENTION_CHANNELS.refresh,
    fixedFailure(refreshAttention, 'The pull requests couldn’t be read.')
  )
  handleTrusted(GITHUB_ATTENTION_CHANNELS.triage, (_event, request) =>
    fixedFailure(() => triageAttention(request), 'The item couldn’t be set aside.')()
  )
  handleTrusted(GITHUB_ATTENTION_CHANNELS.tracking, (_event, request) =>
    fixedFailure(() => changeTracking(request), 'Tracking couldn’t be changed.')()
  )
  handleTrusted(GITHUB_ATTENTION_CHANNELS.visibility, (_event, request) =>
    fixedFailure(() => changeVisibility(request), 'Attention couldn’t be changed.')()
  )
  handleTrusted(GITHUB_ATTENTION_CHANNELS.issueDetails, (_event, request) =>
    fixedFailure(() => readIssueDetails(request), 'The issue couldn’t be read.')()
  )
  handleTrusted(GITHUB_ATTENTION_CHANNELS.authoredIssues, (_event, request) =>
    fixedFailure(() => readAuthoredIssues(request), 'Your issues couldn’t be read.')()
  )
  // Forgetting stays open with GitHub off: it only ever drops what was read.
  handleTrusted(GITHUB_ATTENTION_CHANNELS.forgetAuthored, () => {
    forgetAuthoredIssues()
  })
}
