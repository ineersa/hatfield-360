#!/usr/bin/env bash
set -euo pipefail
pnpm install --frozen-lockfile
# Extract Electron before parallel E2E workers can race its lazy installer.
node -e "require('electron')" >/dev/null
