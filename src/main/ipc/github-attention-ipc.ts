import { GITHUB_ATTENTION_CHANNELS } from '../../shared/github-attention-api'
import { readAttention, refreshAttention, triageAttention } from '../github/attention-store'
import { handleTrusted } from './trusted-ipc'

export function registerGitHubAttentionIpc(): void {
  handleTrusted(GITHUB_ATTENTION_CHANNELS.read, () => readAttention())
  handleTrusted(GITHUB_ATTENTION_CHANNELS.refresh, () => refreshAttention())
  handleTrusted(GITHUB_ATTENTION_CHANNELS.triage, (_event, request) => triageAttention(request))
}
