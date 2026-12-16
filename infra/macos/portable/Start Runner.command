#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec "$(dirname "$0")/node/bin/node" "$(dirname "$0")/launcher.mjs"
