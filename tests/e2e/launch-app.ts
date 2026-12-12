import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseTree, type ParseError } from 'jsonc-parser'

const root = resolve(__dirname, '../..')
// The release workflow points E2E_EXECUTABLE at the packaged app to smoke-test the installable build.
const packagedExecutable = process.env.E2E_EXECUTABLE
const launchTarget = packagedExecutable ? { executablePath: packagedExecutable } : { args: [root] }

/** A fresh temp directory, removed by the returned cleanup. */
export async function makeTempDir(prefix: string): Promise<[string, () => Promise<void>]> {
  const dir = await mkdtemp(join(tmpdir(), `hatfield-e2e-${prefix}-`))
  return [dir, () => rm(dir, { recursive: true, force: true })]
}

/** A command no machine has, as on the release runners. */
const noAgent = { executable: 'hatfield-360-e2e-no-agent', args: [] }

/**
 * Keeps a launch away from the runner's own agents, through the settings the app already has. Without
 * the Hatfield profile the app runs the user's own `hatfield session:list` in every test project, which
 * writes a `.hatfield` folder into it. AGY's conversation catalog is read under the home folder of its
 * profile, so that home is an empty one.
 */
const isolatedAgents = (home: string) => ({
  'agents.hatfield': noAgent,
  'agents.agy': { ...noAgent, env: { HOME: home } }
})

/**
 * Puts them into the launch's settings.json. A test's own keeps its text: what it lacks goes right
 * after the opening brace, so a profile the test sets is the one that runs. One the app can't read as
 * a JSON object (a folder the test made unreadable on purpose, a broken document) is left as it is.
 */
async function isolateAgents(userDataDir: string, home: string): Promise<void> {
  const file = join(userDataDir, 'settings.json')
  const settings = isolatedAgents(home)
  const own = await readFile(file, 'utf8').catch(() => undefined)
  if (own === undefined) {
    await writeFile(file, JSON.stringify(settings), { flag: 'wx' }).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    })
    return
  }
  // Read as the app does, comments and trailing commas included.
  const document = own.trim() === '' ? '{}' : own
  const errors: ParseError[] = []
  const tree = parseTree(document, errors, { allowTrailingComma: true })
  if (errors.length > 0 || tree?.type !== 'object') return
  const present = new Set(
    (tree.children ?? []).map((property) => {
      const key: unknown = property.children?.[0]?.value
      return typeof key === 'string' ? key : undefined
    })
  )
  const missing = Object.entries(settings).filter(([key]) => !present.has(key))
  if (missing.length === 0) return
  const added = JSON.stringify(Object.fromEntries(missing)).slice(1, -1)
  const head = document.slice(0, tree.offset + 1)
  const rest = document.slice(tree.offset + 1)
  await writeFile(file, `${head}${added}${tree.children?.length ? ',' : ' '}${rest}`)
}

/** Whether the app under test is the packaged executable (release smoke tests) rather than the build. */
export const testingPackagedApp = packagedExecutable !== undefined

/**
 * Launches the app with a hidden window, runs `body`, and always closes the app. Each launch gets its
 * own app data folder (so tests never touch the user's), unless `userDataDir` is passed to share one
 * across restarts, or is null to let the app choose its own (with `env` redirecting where that is).
 */
export async function withApp(
  body: (app: ElectronApplication, page: Page) => Promise<void>,
  options: {
    userDataDir?: string | null
    env?: Record<string, string>
    extraArgs?: string[]
    recordVideo?: { dir: string; size: { width: number; height: number } }
  } = {}
): Promise<void> {
  const [ownDir, cleanup] =
    options.userDataDir === undefined
      ? await makeTempDir('user-data')
      : [options.userDataDir, async () => {}]
  // An empty home for the launch: AGY's catalog is read under its profile's HOME, Claude's under the app's CLAUDE_CONFIG_DIR.
  const [agentHome, cleanAgentHome] = await makeTempDir('agent-home')
  if (ownDir !== null) await isolateAgents(ownDir, agentHome)
  // Test terminals run the user's real shell: keep what they type out of the user's history.
  const [historyDir, cleanHistory] = await makeTempDir('shell-history')
  const app = await electron.launch({
    ...launchTarget,
    ...(options.recordVideo ? { recordVideo: options.recordVideo } : {}),
    args: [
      ...(launchTarget.args ?? []),
      '--mute-audio',
      ...(ownDir === null ? [] : [`--user-data-dir=${ownDir}`]),
      ...(options.extraArgs ?? [])
    ],
    env: {
      ...process.env,
      CLAUDE_CONFIG_DIR: agentHome,
      HISTFILE: join(historyDir, 'history'),
      fish_private_mode: '1',
      ...options.env,
      APP_BACKGROUND_LAUNCH: '1'
    }
  })
  try {
    await body(app, await app.firstWindow())
  } finally {
    await app.close()
    await cleanup()
    await cleanHistory()
    await cleanAgentHome()
  }
}

/** Saves visual evidence to test-results/; nothing compares it to a baseline. */
export async function saveScreenshot(page: Page, name: string): Promise<void> {
  // Under xvfb a hidden window's first capture can fail or hang until a frame is composited, so each attempt is short.
  await expect(async () => {
    await page.screenshot({
      path: resolve(root, `test-results/${name}.png`),
      timeout: 1_000,
      // Hidden windows advance CSS transitions slowly; capture their end state.
      animations: 'disabled'
    })
  }).toPass({ timeout: 15_000 })
}

/** Tests that lock a folder need a user that folder permissions apply to: root ignores them. */
export function requireFolderPermissions(): void {
  if (process.getuid?.() === 0)
    throw new Error('Run the E2E suite as a normal user: root ignores folder permissions.')
}
