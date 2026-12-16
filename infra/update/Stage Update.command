#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
export PATH
exec node scripts/stage-update.mjs --guided
