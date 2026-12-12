#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec node dist/server/cli.js --open "$@"
