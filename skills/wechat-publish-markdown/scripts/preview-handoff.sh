#!/bin/sh
set -eu

if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' '{"code":"NODE_UNAVAILABLE","nextAction":"Check Node.js in the Agent shell. If it is already installed, start an Agent shell that can see it. Otherwise install Node.js LTS before resuming."}' >&2
  exit 1
fi

if ! node -e 'var v = process.versions.node.split(".").map(Number); process.exit(v[0] > 22 || (v[0] === 22 && v[1] >= 14) ? 0 : 1)' >/dev/null 2>&1; then
  printf '%s\n' '{"code":"NODE_UNSUPPORTED","nextAction":"Select Node.js 22.14.0 or newer in the Agent shell, then resume the same brief."}' >&2
  exit 1
fi

case "$0" in
  */*) script_dir=${0%/*} ;;
  *) script_dir=. ;;
esac
exec node "$script_dir/preview-handoff.mjs" "$@"
