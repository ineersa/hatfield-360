#!/usr/bin/env bash
set -euo pipefail
: "${HATFIELD_TASK_WORKTREE:?}"
cd -- "$HATFIELD_TASK_WORKTREE"
bash "$(dirname -- "${BASH_SOURCE[0]}")/install-dependencies.sh"
