# PHP language server

PHP files use one language server at a time. The app ships Intelephense and uses it by default. You can try your own Phpactor instead from **Settings → Language servers → PHP → PHP server**. The choice is saved app-wide in `settings.json` as `"languageServers.php.server"` (`"intelephense"` or `"phpactor"`).

## Trying Phpactor

1. Install Phpactor **2025.10.17.0 or newer** yourself, so `phpactor` is an executable file on the PATH the app was started with. The app never downloads or installs it. A launcher started from the desktop may have a different PATH from your shell's.
2. Choose **Phpactor**. The PHP row shows the executable it found or why it found none. Settings only looks for the file and never runs it, so finding it doesn't mean it can start.
3. If it isn't found, install it and choose **Recheck**. Open PHP files that got no server then try again.

When the choice changes, the running PHP servers stop and open PHP files reconnect to the chosen one. Other languages' servers keep running. If Phpactor is chosen but missing, too old or failing, PHP files have no server; the app never falls back to Intelephense. Choose **Intelephense** or reset the setting to switch back.

## Version check

Each time a PHP file would start Phpactor, the app first runs `phpactor --version --no-ansi`:

- directly, without a shell;
- from the file system's root, outside any project;
- with the environment Phpactor itself gets (below);
- given 10 seconds at most.

Phpactor starts only if it prints `Phpactor YYYY.MM.DD.N` for a release of 2025.10.17.0 or later. Anything else is refused with a fixed message and nothing starts. That covers an older release, a development build (`dev-master`), a pre-release, no answer, or an error. The message names an older release's number; it never quotes the rest of the output or any path. A release found to be supported isn't asked again until its file on disk changes.

The 2025.10.17.0 floor is the first release that asks before loading a project's `.phpactor.json`. Older ones load it unasked, and it can turn on tools that run the project's code.

## What Phpactor runs with

- The command is fixed: `phpactor language-server` over stdio, started directly (no shell). The executable is the first regular, executable file named `phpactor` in an absolute PATH folder. Links are followed, folders named `phpactor` are passed over, and relative PATH entries are skipped because they would point into the project. Other languages' servers keep their own lookup.
- Phpactor's environment:
  - PATH holds only the absolute folders of the app's PATH, so its `env php` and the tools it runs (find, git) never come from the project.
  - `PHPACTOR_UNCONDITIONAL_TRUST` is removed.
- Main adds fixed overrides with `--config-extra`:
  - no project Composer autoloader (`composer.enable: false`), since including it can run project code;
  - PHPStan, Psalm, PHP CS Fixer and PHP_CodeSniffer off;
  - Phpactor's trust prompt off (`language_server.enable_trust_check: false`).
- Without your trust, Phpactor doesn't load a project's `.phpactor.json`. To trust one, run `phpactor config:trust` yourself.
- No PHP option from `language-servers.json` or a workspace file reaches Phpactor. Those options are Intelephense's, including its licence key, storage, exclusions and telemetry setting. Settings doesn't show the Intelephense licence while Phpactor is chosen. Phpactor reads its own configuration, such as `~/.config/phpactor/phpactor.json`.
- Phpactor keeps its index in its own cache folder (`~/.cache/phpactor`), not in the project.

## Limits of what is tested

The automated tests never run a real Phpactor: none is installed where they run, and they use no stand-in. They cover the lookup, the command, the environment, the version rules and the Settings and editor behaviour while Phpactor is missing. Neither a live Phpactor session nor macOS (including a managed Mac) has been checked.
