# PHP language server

PHP files use one language server at a time. The app ships Intelephense and uses it by default. You can try your own Phpactor instead from **Settings → Language servers → PHP → PHP server**. The choice is saved app-wide in `settings.json` as `"languageServers.php.server"` (`"intelephense"` or `"phpactor"`).

## Trying Phpactor

1. Install Phpactor yourself, so `phpactor` is an executable on the PATH the app was started with. The app never downloads or installs it. A launcher started from the desktop may have a different PATH from your shell's.
2. Choose **Phpactor**. The PHP row shows the executable it found, or why it found none. Finding it doesn't run it, and Settings never starts a server.
3. If it isn't found, install it and choose **Recheck**. Open PHP files that had no server then try again.

When the choice changes, the running PHP servers stop and open PHP files reconnect to the chosen one. Other languages' servers keep running. If Phpactor is chosen but missing or fails, PHP files have no server: the app never falls back to Intelephense. Choose **Intelephense** or reset the setting to switch back.

## What Phpactor runs with

- The command is fixed: `phpactor language-server` over stdio, started directly (no shell). It is the first absolute `phpactor` on PATH. Relative PATH entries are skipped, because they would point into the project.
- Main adds fixed overrides with `--config-extra`. Phpactor doesn't include the project's Composer autoloader (`composer.enable: false`) because that can run project code. PHPStan, Psalm, PHP CS Fixer and PHP_CodeSniffer stay off.
- The app turns off Phpactor's trust prompt (`language_server.enable_trust_check: false`) and removes `PHPACTOR_UNCONDITIONAL_TRUST` from its environment. Without your trust, Phpactor doesn't load a project's `.phpactor.json`. To trust a project, run `phpactor config:trust` yourself. This needs Phpactor 2025.10.17.0 or later; older releases load a project's config without asking.
- None of PHP's options in `language-servers.json` or a workspace file reach Phpactor. They are Intelephense's: its licence key, storage, exclusions and telemetry setting. Settings doesn't show the Intelephense licence while Phpactor is chosen. Phpactor reads its own configuration, such as `~/.config/phpactor/phpactor.json`.
- Phpactor keeps its index in its own cache folder (`~/.cache/phpactor`), not in the project.
