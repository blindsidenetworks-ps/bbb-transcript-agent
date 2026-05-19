#!/usr/bin/env bash

set -euo pipefail

cd "$(dirname "$0")"

VENV_PYTHON="$(pwd)/.venv/bin/python"
if [ ! -x "$VENV_PYTHON" ] ; then
  echo "Whisper venv python not found: $VENV_PYTHON" >&2
  exit 1
fi

exec "$VENV_PYTHON" whisper_server.py