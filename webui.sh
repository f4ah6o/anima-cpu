#!/usr/bin/env bash
# Starts the anima-cpu WebUI and opens it in the browser. Options are passed on: --port N, --lan, --no-open.
set -euo pipefail
command -v python3 >/dev/null 2>&1 || { echo "webui.sh: python3 is needed (3.9 or later)" >&2; exit 1; }
exec python3 "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/webui/server.py" "$@"
