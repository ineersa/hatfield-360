import type { McpServer, NewSessionRequest } from '@agentclientprotocol/sdk/unstable'
import {
  COMMIT_MESSAGE_SYSTEM_PROMPT,
  HATFIELD_COMMIT_MESSAGE_SYSTEM_PROMPT
} from '../git/commit-message-context'
import { ATTENTION_BRIEF_SYSTEM_PROMPT } from '../github/attention-brief'

/** The workspace map and hunk answers only read. */
export const READ_TOOLS: readonly string[] = ['Read', 'Grep', 'Glob']

export const PLAYBOOK_TOOL = 'save_to_playbook'

export const PLAYBOOK_TOOL_DESCRIPTION = [
  'Save one reusable learning to the workspace playbook, which every later chat in this workspace reads in its instructions.',
  'Call it when the user asks you to save or remember something, and on your own right after you learn something reusable:',
  'a command that finally worked, a project convention, a gotcha that cost time.',
  "Don't save what the playbook already says or what only matters to this chat.",
  'One short, self-contained sentence per entry.'
].join(' ')

/** The chat's prompt without the playbook, which only Claude is offered. */
const CHAT_INTRO = [
  '# Hatfield 360 workspace chat',
  'You answer questions about the projects in this workspace ("where is X implemented", "how does Y work", "find me Z") and run small jobs for the user.',
  'Keep answers short. Cite code in inline code as `path:line` or `path:start-end`, with paths relative to the working directory; the app turns these into links that open the editor.'
].join('\n')

const CHAT_PROMPT = [
  CHAT_INTRO,
  `Use the ${PLAYBOOK_TOOL} tool to keep reusable learnings, as its description says.`
].join('\n')

const chatAppend = (prompt: string, instructions: string): string =>
  [prompt, instructions ? `# Workspace instructions\n\n${instructions}` : '']
    .filter(Boolean)
    .join('\n\n')

export const MAP_PROMPT = [
  'Write the workspace map for the folders you can read: the working directory and the additional directories.',
  'For each folder, read its layout, its AGENTS.md / CLAUDE.md / README and its manifests (package.json, composer.json, castor.php, pyproject.toml, Cargo.toml, go.mod, Makefile, ...).',
  'Answer with only the map in Markdown between the lines `<!-- workspace -->` and `<!-- /workspace -->`:',
  'for each project its absolute path, what it is, the tech stack, where sources and tests are, and its commands (pnpm, composer, castor, uv, make, ...) with what each does.',
  'Be concise: under 150 lines in all. Do not change any file.'
].join('\n')

type SessionSetup = {
  cwd: string
  additionalDirectories: string[]
  /** The workspace map file's text, or empty when there is none. */
  instructions: string
  mcpServers: McpServer[]
  /**
   * The map turn runs read-only, without the chat's prompt or tools. A commit message has no
   * built-in tool and a short prompt of its own in place of Claude Code's, so its turn starts fast.
   * An Attention brief has no tool at all and a prompt of its own.
   */
  purpose: 'chat' | 'map' | 'commit-message' | 'hunk-answers' | 'attention-brief'
}

/**
 * An unpersisted Claude Code session. A chat runs as Claude Code would in a terminal: every
 * built-in tool, and the user's, project's and local settings, CLAUDE.md, skills, plugins and MCP
 * servers beside the app's. The one-turn sessions get only their few tools and the app's servers.
 */
export function newSessionRequest({
  cwd,
  additionalDirectories,
  instructions,
  mcpServers,
  purpose
}: SessionSetup): NewSessionRequest {
  const tools = purpose === 'map' || purpose === 'hunk-answers' ? [...READ_TOOLS] : []
  const append = purpose === 'chat' ? chatAppend(CHAT_PROMPT, instructions) : ''
  return {
    cwd,
    additionalDirectories,
    mcpServers,
    _meta: {
      ...(purpose === 'commit-message'
        ? { systemPrompt: COMMIT_MESSAGE_SYSTEM_PROMPT }
        : purpose === 'attention-brief'
          ? { systemPrompt: ATTENTION_BRIEF_SYSTEM_PROMPT }
          : append
            ? { systemPrompt: { append } }
            : {}),
      claudeCode: {
        options: {
          persistSession: false,
          ...(purpose === 'chat'
            ? { settingSources: ['user', 'project', 'local'], skills: 'all' }
            : { tools, strictMcpConfig: true, settingSources: [] }),
          // Without this Claude Code keeps a memory folder under ~/.claude/projects.
          settings: { autoMemoryEnabled: false }
        }
      }
    }
  }
}

/** The workspace's other folders, which Hatfield's ACP mode has no field for. */
const otherFolders = (directories: string[]): string =>
  directories.length > 0
    ? [
        '# Other workspace folders',
        'The workspace also holds these folders; you may read them as well as the working directory:',
        ...directories.map((directory) => `- ${directory}`)
      ].join('\n')
    : ''

/**
 * A Hatfield session, temporary because the agent runs with `--temporary`. Hatfield has its own
 * tools and settings; the chat's prompt, the workspace's other folders and its instructions end its
 * system prompt. The map turn sends its prompt as the message, so it gets only the folders; a
 * commit message gets its own short prompt.
 */
export function hatfieldSessionRequest({
  cwd,
  additionalDirectories,
  instructions,
  purpose
}: Pick<SessionSetup, 'cwd' | 'additionalDirectories' | 'instructions'> & {
  purpose: 'chat' | 'map' | 'commit-message'
}): NewSessionRequest {
  const folders = otherFolders(additionalDirectories)
  const text =
    purpose === 'commit-message'
      ? HATFIELD_COMMIT_MESSAGE_SYSTEM_PROMPT
      : purpose === 'chat'
        ? chatAppend([CHAT_INTRO, folders].filter(Boolean).join('\n\n'), instructions)
        : folders
  return {
    cwd,
    mcpServers: [],
    ...(text ? { systemPrompt: { mode: 'append', content: [{ type: 'text', text }] } } : {})
  }
}

/**
 * A Hatfield Attention brief's session: the brief's own instructions in place of Hatfield's (the
 * override mode, which an isolated Hatfield keeps to), no MCP servers and no other folder.
 */
export function hatfieldBriefSessionRequest(cwd: string): NewSessionRequest {
  return {
    cwd,
    mcpServers: [],
    systemPrompt: {
      mode: 'override',
      content: [{ type: 'text', text: ATTENTION_BRIEF_SYSTEM_PROMPT }]
    }
  }
}
