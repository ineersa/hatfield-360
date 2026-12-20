import { AgentSoundPreviews } from './AgentSoundPreviews'
import { AgentLaunchSettings, ProfileFields, SandboxSettings } from './AgentLaunchSettings'
import {
  AGENT_PROVIDERS,
  AGENT_PROVIDER_LIST,
  type AgentProvider
} from '../../../../shared/agent-api'
import { matchesShortcut, rendererPlatform, shortcutLabel } from '@/lib/shortcut-keys'
import {
  Bell,
  Bot,
  Box,
  Braces,
  Database,
  FileJson,
  FolderRoot,
  GitBranch,
  Keyboard,
  List,
  Palette,
  PanelLeft,
  RotateCcw,
  Search,
  SquareTerminal,
  Type,
  X,
  type LucideIcon
} from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { CatppuccinRootFolderIcon } from '@/components/icons/CatppuccinIcons'
import { cn } from '@/lib/class-names'
import { cssFontFamily } from '@/lib/css-font-family'
import { useWorkspaceStore } from '@/state/workspace-store'
import { useKeymapStore } from '@/state/keymap-store'
import { useSettingsStore } from '@/state/settings-store'
import { useShellLayoutStore } from '@/state/shell-layout-store'
import {
  DEFAULT_SETTINGS,
  FONT_SIZE_RANGE,
  LINE_HEIGHT_RANGE,
  type IconTheme
} from '../../../../shared/settings-api'
import { themeSettings } from './ColorThemeSettings'
import { CommitMessageSettings } from './CommitMessageSettings'
import { MemorySearchSettings } from './MemorySearchSettings'
import { LanguageServerSettings } from './LanguageServerSettings'
import { FONT_PICKER_ATTRIBUTE, FontPicker } from './FontPicker'
import { NumberStepper } from './NumberStepper'
import { ResetButton } from './ResetButton'
import { settingMenuItems } from './setting-menu-items'
import { TextContextMenu } from '@/components/text-menu/TextContextMenu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'

const PREVIEW_TEXT = 'The quick brown fox jumps over the lazy dog · 0O 1lI {}'

const ICON_THEME_CHOICES: {
  theme: IconTheme
  name: string
  Icon: React.ComponentType<{ className?: string }>
}[] = [
  { theme: 'catppuccin', name: 'Catppuccin', Icon: CatppuccinRootFolderIcon },
  {
    theme: 'lucide',
    name: 'Lucide',
    Icon: ({ className }) => (
      <FolderRoot
        className={cn('text-muted-foreground', className)}
        strokeWidth={1.75}
        aria-hidden
      />
    )
  }
]

function IconThemeSetting(): React.JSX.Element {
  const current = useSettingsStore((state) => state.values['workbench.iconTheme'])
  const editable = useSettingsStore((state) => state.editable)
  const update = useSettingsStore((state) => state.update)
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2 py-4">
      <div>
        <h3 id={headingId} className="type-section-title">
          File icons
        </h3>
        <p className="type-description">
          Icons for folders and files in the Projects panel, the Files view, editor tabs, Git
          changes and search results.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <div role="radiogroup" aria-labelledby={headingId} className="flex flex-wrap gap-2">
          {ICON_THEME_CHOICES.map(({ theme, name, Icon }) => (
            <label
              key={theme}
              className="relative flex h-control cursor-pointer items-center gap-2.5 rounded-component border border-input-border px-3 has-checked:border-primary has-checked:bg-selection has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-default has-disabled:opacity-50"
            >
              <input
                type="radio"
                name="workbench.iconTheme"
                value={theme}
                checked={current === theme}
                disabled={!editable}
                onChange={() => void update('workbench.iconTheme', theme)}
                className="sr-only"
              />
              <Icon className="size-4.5 shrink-0" />
              {name}
            </label>
          ))}
        </div>
        <ResetButton settingKey="workbench.iconTheme" label="File icons" />
      </div>
    </section>
  )
}

function FontSetting({
  name,
  description,
  familyKey,
  sizeKey,
  lineHeightKey
}: {
  name: string
  description: string
  familyKey: 'app.fontFamily' | 'terminal.fontFamily' | 'editor.fontFamily'
  sizeKey: 'app.fontSize' | 'terminal.fontSize' | 'editor.fontSize'
  /** The app's line spacing comes from the theme's text styles and row heights, so it has none. */
  lineHeightKey?: 'terminal.lineHeight' | 'editor.lineHeight'
}): React.JSX.Element {
  const family = useSettingsStore((state) => state.values[familyKey])
  const size = useSettingsStore((state) => state.values[sizeKey])
  const lineHeight = useSettingsStore((state) =>
    lineHeightKey ? state.values[lineHeightKey] : undefined
  )
  const familyCustomized = useSettingsStore((state) => state.customized.includes(familyKey))
  const editable = useSettingsStore((state) => state.editable)
  const update = useSettingsStore((state) => state.update)
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2 py-4">
      <div>
        <h3 id={headingId} className="type-section-title">
          {name} font
        </h3>
        <p className="type-description">{description}</p>
      </div>
      <div className="flex items-center gap-2">
        <FontPicker
          label={`${name} font family`}
          value={family}
          defaultValue={DEFAULT_SETTINGS[familyKey]}
          customized={familyCustomized}
          monospaceFirst={familyKey !== 'app.fontFamily'}
          disabled={!editable}
          onChange={(next) => void update(familyKey, next)}
        />
        <ResetButton settingKey={familyKey} label={`${name} font family`} />
        <NumberStepper
          label={`${name} font size`}
          value={size}
          range={FONT_SIZE_RANGE}
          disabled={!editable}
          onChange={(next) => void update(sizeKey, next)}
        />
        <ResetButton settingKey={sizeKey} label={`${name} font size`} />
      </div>
      {lineHeightKey && lineHeight !== undefined ? (
        <div className="flex items-center gap-2">
          <span className="type-description">Line height</span>
          <NumberStepper
            label={`${name} line height`}
            value={lineHeight}
            range={LINE_HEIGHT_RANGE}
            disabled={!editable}
            onChange={(next) => void update(lineHeightKey, next)}
          />
          <ResetButton settingKey={lineHeightKey} label={`${name} line height`} />
        </div>
      ) : null}
      <p
        aria-label={`${name} font preview`}
        className="truncate rounded-component bg-frame px-2.5 py-2"
        style={{ fontFamily: cssFontFamily(family), fontSize: size, lineHeight }}
      >
        {PREVIEW_TEXT}
      </p>
    </section>
  )
}

const FONT_SETTINGS: {
  name: string
  description: string
  familyKey: 'app.fontFamily' | 'terminal.fontFamily' | 'editor.fontFamily'
  sizeKey: 'app.fontSize' | 'terminal.fontSize' | 'editor.fontSize'
  lineHeightKey?: 'terminal.lineHeight' | 'editor.lineHeight'
}[] = [
  {
    name: 'App',
    description: 'Panels, lists, menus inside the window and the status bar.',
    familyKey: 'app.fontFamily',
    sizeKey: 'app.fontSize'
  },
  {
    name: 'Terminal',
    description: 'Terminal tabs and agent sessions.',
    familyKey: 'terminal.fontFamily',
    sizeKey: 'terminal.fontSize',
    lineHeightKey: 'terminal.lineHeight'
  },
  {
    name: 'Editor',
    description: 'Files opened in the editor.',
    familyKey: 'editor.fontFamily',
    sizeKey: 'editor.fontSize',
    lineHeightKey: 'editor.lineHeight'
  }
]

/** Resets every setting after the user confirms, since it can't be undone from the page. */
function ResetAllButton(): React.JSX.Element | null {
  const anyCustomized = useSettingsStore((state) => state.customized.length > 0)
  const editable = useSettingsStore((state) => state.editable)
  const resetAll = useSettingsStore((state) => state.resetAll)
  const [confirming, setConfirming] = useState(false)
  if (!anyCustomized) return null
  if (!confirming) {
    return (
      <button
        type="button"
        disabled={!editable}
        aria-label="Reset all to defaults"
        title="Reset all to defaults"
        onClick={() => setConfirming(true)}
        className={HEADER_BUTTON_CLASS}
      >
        <RotateCcw className="size-4" aria-hidden />
        <span className="hidden @min-[46em]:inline">Reset all to defaults</span>
      </button>
    )
  }
  return (
    <div
      role="group"
      aria-label="Reset all settings"
      className="flex flex-wrap items-center justify-end gap-1"
    >
      <span className="type-description px-1">Reset every setting?</span>
      <button
        type="button"
        onClick={() => {
          setConfirming(false)
          void resetAll()
        }}
        className={cn(HEADER_BUTTON_CLASS, 'text-error')}
      >
        Reset
      </button>
      <button type="button" onClick={() => setConfirming(false)} className={HEADER_BUTTON_CLASS}>
        Cancel
      </button>
    </div>
  )
}

const HEADER_BUTTON_CLASS =
  'type-button flex h-control shrink-0 items-center gap-2 rounded-button px-2.5 whitespace-nowrap text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50'

function FlagSetting({
  settingKey,
  label,
  description
}: {
  settingKey:
    | 'terminal.gpuAcceleration'
    | 'terminal.trimLeadingWhitespaceOnCopy'
    | 'notifications.agentSounds'
    | 'editor.gitBlame'
    | 'tasks.enabled'
    | 'github.enabled'
  label: string
  description: string
}): React.JSX.Element {
  const enabled = useSettingsStore((state) => state.values[settingKey])
  const editable = useSettingsStore((state) => state.editable)
  const update = useSettingsStore((state) => state.update)
  const descriptionId = useId()
  return (
    <section className="flex items-center gap-2 py-4">
      <label className="flex flex-1 cursor-pointer items-start gap-3 has-disabled:cursor-default has-disabled:opacity-50">
        <input
          type="checkbox"
          checked={enabled}
          disabled={!editable}
          aria-describedby={descriptionId}
          onChange={(event) => void update(settingKey, event.target.checked)}
          className="mt-1 size-4 shrink-0 accent-primary"
        />
        <span>
          <span className="type-section-title block">{label}</span>
          <span id={descriptionId} className="type-description block">
            {description}
          </span>
        </span>
      </label>
      <ResetButton settingKey={settingKey} label={label} />
    </section>
  )
}

type SettingsRow = { terms: string; control: React.ReactNode; sandboxProvider?: AgentProvider }
type SettingsSection = {
  ownHeading?: boolean
  heading?: string
  label: string
  icon: LucideIcon
  description?: React.ReactNode
  rows: SettingsRow[]
}

function flag(
  settingKey: React.ComponentProps<typeof FlagSetting>['settingKey'],
  label: string,
  description: string
): SettingsRow {
  return {
    terms: `${settingKey} ${label} ${description}`,
    control: <FlagSetting settingKey={settingKey} label={label} description={description} />
  }
}

function SandboxDescription(): React.JSX.Element {
  const hasFolders = useWorkspaceStore((state) => Boolean(state.workspace?.folders.length))
  return hasFolders ? (
    <>
      Right-click a project and open its Launch menu to choose a sandbox or the default profile.
      Project sandboxes also appear in its repositories and worktrees.
    </>
  ) : (
    <>Add a project to the workspace to set up a sandbox.</>
  )
}

const SECTIONS: SettingsSection[] = [
  {
    label: 'Appearance',
    icon: Palette,
    rows: [
      ...themeSettings,
      {
        terms: 'File icons folders workbench.iconTheme Catppuccin Lucide',
        control: <IconThemeSetting />
      }
    ]
  },
  {
    label: 'Activity bar',
    icon: PanelLeft,
    rows: [
      flag(
        'tasks.enabled',
        'Tasks',
        'The workflow board and History of the workspace’s projects and those added to Tasks, read through gh. Off removes the view and reads nothing for it.'
      ),
      flag(
        'github.enabled',
        'GitHub',
        'Attention, Repositories, Dependabot alerts and Brief me. Off removes the view and stops its reads and briefs. Tasks and Git keep working either way.'
      )
    ]
  },
  {
    label: 'Fonts',
    icon: Type,
    rows: FONT_SETTINGS.map((setting) => ({
      terms: `${setting.name} family size ${setting.familyKey} ${setting.sizeKey} ${setting.lineHeightKey ?? ''} ${setting.description}`,
      control: <FontSetting {...setting} />
    }))
  },
  {
    label: 'Editor & terminal',
    icon: SquareTerminal,
    rows: [
      flag(
        'editor.gitBlame',
        "Git blame on the caret's line",
        'Shows who last changed the line with the caret, and why, at its end. Hover it for the whole commit message. Toggle Git Blame in the editor turns it on and off.'
      ),
      flag(
        'terminal.gpuAcceleration',
        'Terminal GPU rendering',
        'Draws terminals with WebGL. Turn it off if terminal text looks garbled or flickers.'
      ),
      flag(
        'terminal.trimLeadingWhitespaceOnCopy',
        'Trim leading whitespace on copy',
        'Remove spaces and tabs at the start of each copied line. Terminal output stays unchanged.'
      )
    ]
  },
  {
    label: 'Notifications',
    icon: Bell,
    rows: [
      flag(
        'notifications.agentSounds',
        'Agent notification sounds',
        'Play a cue for agent completion, input requests, and failures when you’re not viewing the agent’s terminal in the focused app.'
      ),
      {
        terms:
          'agent sounds preview presets completed needs input failed notifications.completedSound notifications.needsInputSound notifications.failedSound',
        control: <AgentSoundPreviews />
      }
    ]
  },
  {
    label: 'Agents',
    icon: Bot,
    heading: 'Agent launch profiles',
    description:
      'Use an executable name or path. Arguments are literal: for caffeinate -i claude, enter caffeinate and ["-i", "claude"]. Choose model and effort in the agent, not its launch arguments.',
    rows: [
      ...AGENT_PROVIDER_LIST.map((provider) => ({
        terms: `Use ${provider} agents.${provider}.enabled launch profile command executable arguments environment JSON`,
        control: <ProfileFields provider={provider} />
      })),
      {
        terms:
          'Workspace chat agent chat.provider Claude Hatfield default model reasoning effort GitHub Brief me chat.model chat.effort chat.hatfield.model chat.hatfield.effort workers per lead agents.workersPerLead restore delay seconds agents.hatfieldRestoreDelaySeconds',
        control: <AgentLaunchSettings />
      }
    ]
  },
  {
    label: 'Sandboxes',
    icon: Box,
    description: <SandboxDescription />,
    rows: AGENT_PROVIDER_LIST.map((provider) => ({
      sandboxProvider: provider,
      terms: `agents.sandboxes Add ${AGENT_PROVIDERS[provider]} sandbox name command wrapper executable arguments project repository root folder worktree${provider === 'claude' ? ' resume restore conversation' : ''}`,
      control: <SandboxSettings provider={provider} />
    }))
  },
  {
    label: 'Git',
    icon: GitBranch,
    rows: [
      {
        terms:
          'your rules for commit messages optional agent provider model effort git.commitMessage.instructions git.commitMessage.provider git.commitMessage.model git.commitMessage.effort Claude Hatfield',
        control: <CommitMessageSettings />
      }
    ]
  },
  {
    label: 'Memory',
    icon: Database,
    rows: [
      {
        terms:
          'memory.enabled search librarian MCP endpoint token environment variable time limit seconds timeout memory.librarianUrl memory.librarianTokenVariable memory.librarianTimeoutSeconds',
        control: <MemorySearchSettings />
      }
    ]
  },
  {
    label: 'Language servers',
    ownHeading: true,
    icon: Braces,
    rows: [
      {
        terms:
          'language-servers.json LSP completion diagnostics definition configuration options typescript javascript html css json python ty go gopls rust rust-analyzer php intelephense phpactor languageServers.php.server licence license',
        control: <LanguageServerSettings />
      }
    ]
  }
]

const ALL = 'All settings'
const FIND = rendererPlatform === 'darwin' ? 'Command+F' : 'Ctrl+F'

/** Whether a form on the page holds typing its Save button hasn't saved; its fields start from defaultValue. */
const hasUnsavedForm = (page: HTMLElement | null): boolean =>
  [
    ...(page?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'form input, form textarea'
    ) ?? [])
  ].some((field) => field.value !== field.defaultValue) ||
  [...(page?.querySelectorAll<HTMLSelectElement>('form select') ?? [])].some((field) =>
    [...field.options].some((option) => option.selected !== option.defaultSelected)
  )

export function SettingsPage(): React.JSX.Element {
  const editable = useSettingsStore((state) => state.editable)
  const openFile = useSettingsStore((state) => state.openFile)
  const openKeybindings = useKeymapStore((state) => state.openFile)
  const close = useShellLayoutStore((state) => state.closeSettings)
  const page = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [confirmingClose, setConfirmingClose] = useState(false)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState(ALL)
  const sandboxes = useSettingsStore((state) => state.values['agents.sandboxes'])
  // Search labels, aliases and sandbox names, never values such as profile environments.
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const sections = SECTIONS.map((section) => {
    const rows = section.rows.map((row) => {
      const names = row.sandboxProvider
        ? sandboxes
            .filter((item) => item.provider === row.sandboxProvider)
            .map((item) => item.name)
            .join(' ')
        : ''
      const text = `${section.label} ${section.heading ?? ''} ${row.terms} ${names}`.toLowerCase()
      return { ...row, matches: words.every((word) => text.includes(word)) }
    })
    return { ...section, rows, count: rows.filter((row) => row.matches).length }
  })
  const count = sections.reduce((sum, section) => sum + section.count, 0)
  const navigation = [{ label: ALL, icon: List, count }, ...sections]
  const selected = sections.find((item) => item.label === category && item.count > 0)
  const shown = selected?.count ?? count
  function selectSection(label: string): void {
    setCategory(label)
    content.current?.scrollTo(0, 0)
  }
  const filter = useCallback((text: string) => {
    setQuery(text)
    setCategory(ALL)
    content.current?.scrollTo(0, 0)
  }, [])
  // Unsaved typing in a form is asked about before the page closes over it.
  const requestClose = useCallback(() => {
    if (hasUnsavedForm(page.current)) setConfirmingClose(true)
    else close()
  }, [close])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      // A menu or popup the key closed has handled it.
      if (event.defaultPrevented || confirmingClose) return
      // Escape inside a font picker closes only the picker.
      const inPicker =
        event.target instanceof Element && event.target.closest(`[${FONT_PICKER_ATTRIBUTE}]`)
      if (inPicker || event.isComposing) return
      if (matchesShortcut(event, FIND)) {
        event.preventDefault()
        search.current?.select()
      } else if (event.key === 'Escape') {
        if (query) {
          event.preventDefault()
          filter('')
          search.current?.focus()
        } else requestClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [requestClose, confirmingClose, query, filter])

  return (
    <TextContextMenu renderItems={settingMenuItems}>
      <div ref={page} className="@container mx-auto flex min-h-0 min-w-0 max-w-5xl flex-1 flex-col">
        <header className="flex shrink-0 items-center gap-2 border-b border-separator px-3 py-2 @min-[46em]:px-4 @min-[46em]:py-3">
          <h1 className="type-page-title min-w-0 flex-1 truncate">Settings</h1>
          <div className="flex min-w-0 flex-wrap justify-end gap-x-1">
            <ResetAllButton />
            <button
              type="button"
              aria-label="Open settings.json"
              title="Open settings.json"
              onClick={() => void openFile()}
              className={HEADER_BUTTON_CLASS}
            >
              <FileJson className="size-4" aria-hidden />
              <span className="hidden @min-[46em]:inline">Open settings.json</span>
            </button>
            <button
              type="button"
              aria-label="Open keybindings.json"
              title="Open keybindings.json"
              onClick={() => void openKeybindings()}
              className={HEADER_BUTTON_CLASS}
            >
              <Keyboard className="size-4" aria-hidden />
              <span className="hidden @min-[46em]:inline">Open keybindings.json</span>
            </button>
          </div>
          <button
            type="button"
            aria-label="Close Settings"
            onClick={requestClose}
            className="flex size-icon-button items-center justify-center rounded-button text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <X className="size-4" aria-hidden />
          </button>
        </header>
        {editable ? null : (
          <p
            role="status"
            aria-label="Settings file errors"
            className="rounded-banner border border-error-border bg-error-background px-3 py-2"
          >
            settings.json has errors, so settings can't be changed here. Fix the file with Open
            settings.json.
          </p>
        )}
        <div className="flex min-h-0 flex-1 flex-col @3xl:flex-row">
          <div className="flex shrink-0 gap-2 border-b border-separator p-3 @3xl:w-60 @3xl:flex-col @3xl:border-r @3xl:border-b-0 @3xl:py-5">
            <div className="flex h-control min-w-0 flex-1 items-center gap-2 rounded-component border border-input-border bg-input px-2 text-muted-foreground focus-within:border-primary @3xl:flex-none">
              <Search aria-hidden className="size-4 shrink-0" />
              <input
                ref={search}
                type="search"
                aria-label="Search settings"
                placeholder="Search settings"
                value={query}
                onChange={(event) => filter(event.target.value)}
                className="type-body min-w-0 flex-1 bg-transparent text-input-foreground outline-none [&::-webkit-search-cancel-button]:hidden"
              />
              {query ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  className="rounded-component hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    filter('')
                    search.current?.focus()
                  }}
                >
                  <X className="size-4" aria-hidden />
                </button>
              ) : (
                <kbd className="type-shortcut hidden @min-[30em]:inline">
                  {shortcutLabel(FIND, rendererPlatform)}
                </kbd>
              )}
            </div>
            <nav
              aria-label="Settings sections"
              className="flex min-w-0 max-w-1/2 flex-col gap-1 overflow-y-auto @3xl:max-w-none"
            >
              <select
                aria-label="Settings section"
                value={selected?.label ?? ALL}
                onChange={(event) => selectSection(event.target.value)}
                className="type-body h-control rounded-component border border-input-border bg-input px-2 text-input-foreground focus-visible:ring-2 focus-visible:ring-ring @3xl:hidden"
              >
                {navigation.map(({ label, count: matches }) => (
                  <option key={label} value={label} disabled={!matches}>
                    {label}
                    {words.length ? ` (${matches})` : ''}
                  </option>
                ))}
              </select>
              {navigation.map(({ label, icon: Icon, count: matches }) => {
                const active = (selected?.label ?? ALL) === label
                return (
                  <button
                    key={label}
                    type="button"
                    aria-label={label}
                    aria-current={active ? 'page' : undefined}
                    disabled={!matches}
                    onClick={() => selectSection(label)}
                    className={cn(
                      'type-body hidden shrink-0 items-center gap-2 rounded-component px-2.5 py-1.5 text-left outline-none @3xl:flex focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50',
                      active ? 'bg-selection text-selection-foreground' : 'enabled:hover:bg-hover'
                    )}
                  >
                    <Icon aria-hidden className="size-4 shrink-0" />
                    {label}
                    {words.length > 0 && matches > 0 && (
                      <span aria-hidden className="ml-auto tabular-nums">
                        {matches}
                      </span>
                    )}
                  </button>
                )
              })}
            </nav>
          </div>
          <div ref={content} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-8 @3xl:px-8">
            <div className="mx-auto max-w-2xl">
              {words.length > 0 && (
                <p role="status" className="type-description pt-5">
                  {shown
                    ? `${shown} matching ${shown === 1 ? 'group' : 'groups'}`
                    : 'No settings found. Try a shorter search or clear the search field.'}
                </p>
              )}
              {/* Filtering must leave unsaved forms mounted for the close guard. */}
              {sections.map(({ label, description, rows, count: matches, ownHeading, heading }) => (
                <div
                  key={label}
                  hidden={!matches || (selected !== undefined && selected.label !== label)}
                >
                  {!ownHeading && (
                    <div className="pt-5 pb-1">
                      <h2 className="type-page-title">{heading ?? label}</h2>
                      {description && <p className="type-description mt-1">{description}</p>}
                    </div>
                  )}
                  <div className="divide-y divide-separator">
                    {rows.map(({ terms, matches: visible, control }) => (
                      <div key={terms} hidden={!visible}>
                        {control}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
        <AlertDialog open={confirmingClose} onOpenChange={setConfirmingClose}>
          <AlertDialogContent>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              A form on this page has changes that weren't saved. Closing Settings drops them.
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep Editing</AlertDialogCancel>
              <AlertDialogAction primary autoFocus onClick={close}>
                Discard
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </TextContextMenu>
  )
}
