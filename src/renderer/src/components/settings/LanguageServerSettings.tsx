import { CircleAlert, CircleCheck, FileJson, KeyRound, Package, RefreshCw } from 'lucide-react'
import { useEffect, useId } from 'react'
import { reattachUnconnected } from '@/components/editor/language-clients'
import { useLanguageServerSettingsStore } from '@/state/language-server-settings-store'
import { useSettingsStore } from '@/state/settings-store'
import {
  type IntelephenseLicence,
  type LanguageServerOptionBlock,
  type LanguageServerOverview,
  PHP_LANGUAGES,
  PHPACTOR_MINIMUM
} from '../../../../shared/language-server-settings-api'
import { PHP_SERVERS, type PhpServer } from '../../../../shared/settings-api'
import { ResetButton } from './ResetButton'

const PHP_SERVER_KEY = 'languageServers.php.server'

const PHP_SERVER_HINTS: Record<PhpServer, string> = {
  intelephense: 'comes with the app',
  phpactor: 'your own, from PATH'
}

const CHOICE =
  'relative flex h-control cursor-pointer items-center gap-1.5 rounded-component border border-input-border px-3 has-checked:border-primary has-checked:bg-selection has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-default has-disabled:opacity-50'

const BLOCK_LABELS: Record<LanguageServerOptionBlock, string> = {
  settings: 'settings',
  initializationOptions: 'start options'
}

const blockList = (blocks: LanguageServerOptionBlock[]): string =>
  blocks.map((block) => BLOCK_LABELS[block]).join(' and ')

/** Where a server's options come from, in one sentence. */
function optionsSource({ user, workspace, phpServer }: LanguageServerOverview): string {
  if (phpServer === 'phpactor')
    return "Phpactor reads its own configuration. PHP's options in language-servers.json are Intelephense's and never reach it."
  if (user.length === 0 && workspace.length === 0) return "The app's own options."
  const yours = `Your ${blockList(user)} from language-servers.json`
  if (workspace.length === 0) return `${yours}.`
  const theirs = `this workspace's ${blockList(workspace)}`
  if (user.length === 0) return `The app's own options, with ${theirs} over them.`
  return `${yours}, with ${theirs} over them.`
}

function Command({ command }: Pick<LanguageServerOverview, 'command'>): React.JSX.Element {
  if (command.kind === 'bundled')
    return (
      <span className="type-hint flex items-center gap-1.5">
        <Package className="size-3.5 shrink-0" aria-hidden />
        Comes with the app
      </span>
    )
  if (command.kind === 'found')
    return (
      <span className="type-hint flex min-w-0 items-center gap-1.5">
        <CircleCheck className="size-3.5 shrink-0 text-success" aria-hidden />
        <span className="truncate font-mono" title={command.file}>
          {command.file}
        </span>
      </span>
    )
  return (
    <span className="type-hint flex items-start gap-1.5 text-warning">
      <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>{command.message}</span>
    </span>
  )
}

function Licence({ licence }: { licence: IntelephenseLicence }): React.JSX.Element {
  return (
    <div role="group" className="flex flex-col gap-1" aria-label="Intelephense licence key">
      <span className="type-description flex items-center gap-1.5">
        <KeyRound className="size-3.5 shrink-0" aria-hidden />
        Licence key
        {licence.fromSettings
          ? ': set by licenceKey in language-servers.json'
          : licence.found
            ? ': found'
            : ': none found, so premium features are off'}
      </span>
      <span className="type-hint">
        {licence.fromSettings
          ? 'It is used instead of these files, which the app looks for in order:'
          : 'The app looks for these files in order and passes the first it finds:'}
      </span>
      <ul className="flex flex-col gap-0.5 pl-5">
        {licence.searched.map((file) => (
          <li key={file} className="type-hint flex items-center gap-1.5">
            <span className="truncate font-mono" title={file}>
              {file}
            </span>
            {file === licence.found ? (
              <span className="flex shrink-0 items-center gap-1 text-success">
                <CircleCheck className="size-3.5" aria-hidden />
                found
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Which PHP server runs, saved app-wide in settings.json; only one runs at a time. */
function PhpServerChoice(): React.JSX.Element {
  const current = useSettingsStore((state) => state.values[PHP_SERVER_KEY])
  const editable = useSettingsStore((state) => state.editable)
  const update = useSettingsStore((state) => state.update)
  const labelId = useId()
  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="type-description">
        PHP server
      </span>
      <div className="flex items-center gap-2">
        <div role="radiogroup" aria-labelledby={labelId} className="flex flex-wrap gap-2">
          {PHP_SERVERS.map(({ value, name }) => (
            <label key={value} className={CHOICE}>
              <input
                type="radio"
                name={PHP_SERVER_KEY}
                value={value}
                checked={current === value}
                disabled={!editable}
                onChange={() => void update(PHP_SERVER_KEY, value)}
                className="sr-only"
              />
              {name}
              <span className="type-hint">({PHP_SERVER_HINTS[value]})</span>
            </label>
          ))}
        </div>
        <ResetButton settingKey={PHP_SERVER_KEY} label="PHP server" />
      </div>
    </div>
  )
}

/** Looks for the chosen PHP server again, and gives open PHP files that found none another try. */
function Recheck(): React.JSX.Element {
  const load = useLanguageServerSettingsStore((state) => state.load)
  return (
    <button
      type="button"
      onClick={() => {
        void load()
        reattachUnconnected(PHP_LANGUAGES)
      }}
      className="type-button flex h-control shrink-0 items-center gap-2 self-start rounded-button px-2.5 whitespace-nowrap text-link hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <RefreshCw className="size-4" aria-hidden />
      Recheck
    </button>
  )
}

/** The chosen PHP server's status, once Settings have shown the one main describes. */
function PhpServerStatus({ server }: { server: LanguageServerOverview }): React.JSX.Element {
  const chosen = useSettingsStore((state) => state.values[PHP_SERVER_KEY])
  if (server.phpServer !== chosen)
    return (
      <p role="status" className="type-hint">
        Checking for {PHP_SERVERS.find(({ value }) => value === chosen)?.name}…
      </p>
    )
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2">
        <Command command={server.command} />
        {chosen === 'phpactor' ? <Recheck /> : null}
      </div>
      {chosen === 'phpactor' ? (
        <p className="type-hint">
          Needs Phpactor {PHPACTOR_MINIMUM} or newer. Its version is checked when a PHP file starts
          it, never here.
        </p>
      ) : null}
    </>
  )
}

function Server({ server }: { server: LanguageServerOverview }): React.JSX.Element {
  const chosen = useSettingsStore((state) => state.values[PHP_SERVER_KEY])
  const php = server.phpServer !== undefined
  // Intelephense's licence, never shown while Phpactor is chosen, not even before the row catches up.
  const licence = php && server.phpServer !== chosen ? undefined : server.licence
  return (
    <li aria-label={`${server.name} language server`} className="flex flex-col gap-1.5 py-3">
      <div className="flex items-baseline gap-2">
        <h3 className="type-section-title">{server.name}</h3>
        <span className="type-hint truncate">{server.languages.join(', ')}</span>
      </div>
      {php ? <PhpServerChoice /> : null}
      {php ? <PhpServerStatus server={server} /> : <Command command={server.command} />}
      <p className="type-hint">{optionsSource(server)}</p>
      {server.refused.length > 0 ? (
        <p role="alert" className="type-hint flex items-start gap-1.5 text-warning">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            The workspace file sets options a workspace may not, which are ignored:{' '}
            <span className="font-mono">{server.refused.join(', ')}</span>
          </span>
        </p>
      ) : null}
      {licence ? <Licence licence={licence} /> : null}
    </li>
  )
}

/** Every language server: whether it can run, what is set for it, and for PHP where its licence comes from. */
export function LanguageServerSettings(): React.JSX.Element {
  const servers = useLanguageServerSettingsStore((state) => state.servers)
  const error = useLanguageServerSettingsStore((state) => state.error)
  const workspaceProblems = useLanguageServerSettingsStore((state) => state.workspaceProblems)
  const load = useLanguageServerSettingsStore((state) => state.load)
  const openFile = useLanguageServerSettingsStore((state) => state.openFile)
  useEffect(() => void load(), [load])
  return (
    <section className="flex flex-col gap-2 py-4" aria-label="Language servers">
      <div className="flex items-start gap-2">
        <div className="flex-1">
          <h2 className="type-section-title">Language servers</h2>
          <p className="type-description">
            Each language&apos;s server gives the editor completion, diagnostics and Go to
            Definition. Change a server&apos;s options in language-servers.json: settings reach
            running servers when you save, start options restart them. A workspace file can set its
            own in &quot;languageServers&quot;.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void openFile()}
          className="type-button flex h-control shrink-0 items-center gap-2 rounded-button px-2.5 whitespace-nowrap text-link hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <FileJson className="size-4" aria-hidden />
          Open language-servers.json
        </button>
      </div>
      {workspaceProblems.length > 0 ? (
        <div
          role="alert"
          aria-label="Workspace language server problems"
          className="type-hint flex items-start gap-1.5 text-warning"
        >
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            The workspace file&apos;s &quot;languageServers&quot; has entries the app can&apos;t
            use, which are ignored. {workspaceProblems.join(' ')}
          </span>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="type-hint text-error">
          {error}
        </p>
      ) : servers === null ? (
        <p role="status" className="type-hint">
          Checking which servers are installed…
        </p>
      ) : (
        <ul aria-label="Language servers" className="flex flex-col divide-y divide-separator">
          {servers.map((server) => (
            <Server key={server.name} server={server} />
          ))}
        </ul>
      )}
    </section>
  )
}
