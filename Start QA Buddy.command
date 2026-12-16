#!/bin/sh
set -eu
cd "$(dirname "$0")"
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
export PATH
if ! command -v node >/dev/null 2>&1; then
  echo "Install Node.js 22.13 or newer, then reopen Start QA Buddy."
  exit 1
fi
exec node scripts/launch-local.mjs --guided
