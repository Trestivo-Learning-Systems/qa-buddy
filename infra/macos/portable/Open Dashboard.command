#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec ./node/bin/node apps/runner/dashboard-client.mjs
