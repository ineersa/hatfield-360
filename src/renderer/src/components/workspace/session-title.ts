import type { AgentSession } from '../../../../shared/agent-api'

/** The wrapper may have included its label in the last prompt. Only a known launch can supply one. */
export function sessionTitle({
  title,
  sandbox
}: Pick<AgentSession, 'title' | 'sandbox'>): string | undefined {
  const text = title?.trim()
  if (!sandbox) return text
  const label = `[${sandbox}]`
  const prefix = [label, `[sandbox ${sandbox}]`].find((candidate) => text?.startsWith(candidate))
  const prompt = prefix ? text?.slice(prefix.length).trimStart() : text
  return prompt ? `${label} ${prompt}` : label
}
