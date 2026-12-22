import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseTree, type ParseError } from 'jsonc-parser'

const root = resolve(__dirname, '../..')
// The release workflow points E2E_EXECUTABLE at the packaged app to smoke-test the installable build.
const packagedExecutable = process.env.E2E_EXECUTABLE
const launchTarget = packagedExecutable ? { executablePath: packagedExecutable } : { args: [root] }

/**
 * Where a test that moves files to the trash keeps both its project and its XDG_DATA_HOME: GLib
 * refuses to trash from a RAM disk, which /tmp can be, or across filesystems.
 */
export const trashableTempDir = process.platform === 'linux' ? '/var/tmp' : tmpdir()

/** A fresh directory in `parent` by its real path (macOS's temp folder is behind a symlink), removed by the returned cleanup. */
export async function makeTempDir(
  prefix: string,
  parent = tmpdir()
): Promise<[string, () => Promise<void>]> {
  const dir = await realpath(await mkdtemp(join(parent, `hatfield-e2e-${prefix}-`)))
  return [dir, () => rm(dir, { recursive: true, force: true })]
}

/** A command no machine has, as on the release runners. */
const noAgent = { executable: 'hatfield-360-e2e-no-agent', args: [] }

/**
 * Keeps a launch away from the runner's own agents, through the settings the app already has. Without
 * the Hatfield profile the app runs the user's own `hatfield session:list` in every test project, which
 * writes a `.hatfield` folder into it. Without Claude's, Settings would ask the user's own Claude Code
 * for its models. AGY's conversation catalog is read under the home folder of its profile, so that home
 * is an empty one.
 */
const isolatedAgents = (home: string) => ({
  'agents.claude': noAgent,
  'agents.hatfield': noAgent,
  'agents.agy': { ...noAgent, env: { HOME: home } }
})

/**
 * `text` with them added, if it is a settings document the app reads as a JSON object. A test's own
 * keeps its text: what it lacks goes right after the opening brace, so a profile the test sets is
 * the one that runs. One the app can't read as an object (a broken document) is left as it is.
 */
function withIsolatedAgents(text: string, home: string): string {
  const settings = isolatedAgents(home)
  // Read as the app does, comments and trailing commas included.
  const document = text.trim() === '' ? '{}' : text
  const errors: ParseError[] = []
  const tree = parseTree(document, errors, { allowTrailingComma: true })
  if (errors.length > 0 || tree?.type !== 'object') return text
  const present = new Set(
    (tree.children ?? []).map((property) => {
      const key: unknown = property.children?.[0]?.value
      return typeof key === 'string' ? key : undefined
    })
  )
  const missing = Object.entries(settings).filter(([key]) => !present.has(key))
  if (missing.length === 0) return text
  const added = JSON.stringify(Object.fromEntries(missing)).slice(1, -1)
  const head = document.slice(0, tree.offset + 1)
  const rest = document.slice(tree.offset + 1)
  return `${head}${added}${tree.children?.length ? ',' : ' '}${rest}`
}

/** Puts them into the launch's settings.json; a file the app can't read (a folder made on purpose) is left alone. */
async function isolateAgents(userDataDir: string, home: string): Promise<void> {
  const file = join(userDataDir, 'settings.json')
  const own = await readFile(file, 'utf8').catch(() => undefined)
  if (own === undefined) {
    await writeFile(file, JSON.stringify(isolatedAgents(home)), { flag: 'wx' }).catch(
      (error: unknown) => {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      }
    )
    return
  }
  const isolated = withIsolatedAgents(own, home)
  if (isolated !== own) await writeFile(file, isolated)
}

/** The agent home of each running launch, by its user data folder. */
const agentHomes = new Map<string, string>()

/**
 * Replaces a running launch's settings.json with `text` in one write, keeping the agent isolation the
 * launcher added: a plain write drops it, and the app would then run the runner's own agents.
 */
export async function writeSettings(userDataDir: string, text: string): Promise<void> {
  const home = agentHomes.get(userDataDir)
  if (home === undefined) throw new Error(`No app is running with ${userDataDir}`)
  await writeFile(join(userDataDir, 'settings.json'), withIsolatedAgents(text, home))
}

/** Whether the app under test is the packaged executable (release smoke tests) rather than the build. */
export const testingPackagedApp = packagedExecutable !== undefined

type LaunchOptions = {
  userDataDir?: string | null
  env?: Record<string, string>
  extraArgs?: string[]
  recordVideo?: { dir: string; size: { width: number; height: number } }
}

/**
 * A running app and its window. `close` quits it and removes what the launch made; `abandon` does
 * the same after a failure, ending the app at once: quitting can wait on a question to the user
 * (unsaved changes), which would hide the failure behind a timeout.
 */
export type LaunchedApp = {
  app: ElectronApplication
  page: Page
  close: () => Promise<void>
  abandon: () => Promise<void>
}

/**
 * Launches the app with a hidden window. Each launch gets its own app data folder (so tests never
 * touch the user's), unless `userDataDir` is passed to share one across restarts, or is null to let
 * the app choose its own (with `env` redirecting where that is). Tests that share one app across
 * several of them launch it with this; the rest use withApp.
 */
export async function launchApp(options: LaunchOptions = {}): Promise<LaunchedApp> {
  const [ownDir, cleanup] =
    options.userDataDir === undefined
      ? await makeTempDir('user-data')
      : [options.userDataDir, async () => {}]
  // An empty home for the launch: AGY's catalog is read under its profile's HOME, Claude's under the app's CLAUDE_CONFIG_DIR.
  const [agentHome, cleanAgentHome] = await makeTempDir('agent-home')
  if (ownDir !== null) {
    await isolateAgents(ownDir, agentHome)
    agentHomes.set(ownDir, agentHome)
  }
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
  const removeLaunchFiles = async (): Promise<void> => {
    if (ownDir !== null) agentHomes.delete(ownDir)
    await cleanup()
    await cleanHistory()
    await cleanAgentHome()
  }
  const close = async (): Promise<void> => {
    await app.close()
    await removeLaunchFiles()
  }
  const abandon = async (): Promise<void> => {
    const child = app.process()
    if (child.exitCode === null && child.signalCode === null) {
      const closed = app.waitForEvent('close')
      child.kill('SIGKILL')
      await closed
    }
    await removeLaunchFiles()
  }
  try {
    return { app, page: await app.firstWindow(), close, abandon }
  } catch (error) {
    await abandon()
    throw error
  }
}

/** Launches the app (see launchApp), runs `body`, and always closes the app. */
export async function withApp(
  body: (app: ElectronApplication, page: Page) => Promise<void>,
  options: LaunchOptions = {}
): Promise<void> {
  const { app, page, close, abandon } = await launchApp(options)
  try {
    await body(app, page)
  } catch (error) {
    // The app is gone before Playwright could capture it; the release workflow uploads these.
    await page
      .evaluate(
        `JSON.stringify({ hasFocus: document.hasFocus(), activeElement: document.activeElement?.cloneNode().outerHTML })`
      )
      .then((focus) => writeFile(test.info().outputPath('focus.json'), String(focus)))
      .catch(() => {})
    await page
      .screenshot({ path: test.info().outputPath('failure.png'), timeout: 5_000 })
      .catch(() => {})
    await abandon()
    throw error
  }
  await close()
}

/** Whether saveScreenshot writes anything: screenshots are for a person or agent inspecting the UI. */
const screenshots = process.env.E2E_SCREENSHOTS === '1' || process.env.E2E_AGENT_DEMO === '1'

/**
 * Saves visual evidence to test-results/ when E2E_SCREENSHOTS=1 (or E2E_AGENT_DEMO=1); nothing
 * compares it to a baseline, so a routine run skips it.
 */
export async function saveScreenshot(page: Page, name: string): Promise<void> {
  if (!screenshots) return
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
