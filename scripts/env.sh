# Shared by the Bash development and test commands.
PROJECT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$PROJECT_DIR"
JAVACAM_RUNTIME_DIR=$(realpath -m "${JAVACAM_RUNTIME_DIR:-$PROJECT_DIR/data}")
export JAVACAM_RUNTIME_DIR
RUN_DIR="$JAVACAM_RUNTIME_DIR/dev"
PROJECT_NAME=${COMPOSE_PROJECT_NAME:-java-cam}

compose() {
  docker compose --project-name "$PROJECT_NAME" --file "$PROJECT_DIR/compose.yaml" --env-file "$JAVACAM_CONFIG_FILE" "$@"
}

init_env() {
  mkdir -p "$RUN_DIR" "$JAVACAM_RUNTIME_DIR"/{documents,kesearch,pageindex}
  if [[ -z ${JAVACAM_CONFIG_FILE:-} ]]; then
    JAVACAM_CONFIG_FILE="$RUN_DIR/local-config"
    if [[ -e .env || ${1:-} == init ]]; then JAVACAM_CONFIG_FILE="$PROJECT_DIR/.env"; fi
  fi
  if [[ ! -e $JAVACAM_CONFIG_FILE ]]; then
    python3 - "$JAVACAM_CONFIG_FILE" "$RUN_DIR/local-config" <<'PY'
import os
import secrets
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile

target, local = map(Path, sys.argv[1:])

def publish(path, text):
    # Publish a complete mode-0600 file and preserve concurrent creators.
    with NamedTemporaryFile(mode="w", dir=path.parent) as tmp:
        tmp.write(text)
        tmp.flush()
        try:
            os.link(tmp.name, path)
        except FileExistsError:
            pass

if not local.exists():
    text = Path(".env.example").read_text()
    for key in ("MYSQL_PASSWORD", "MYSQL_ROOT_PASSWORD"):
        text = text.replace(f"{key}=\n", f"{key}={secrets.token_hex(24)}\n")
    publish(local, text)
if target != local:
    publish(target, local.read_text())
PY
  fi
  # Keep the local Java-to-worker credential stable across container restarts.
  python3 - "$RUN_DIR/worker-token" <<'PYTOKEN'
import os, secrets, sys, tempfile
path = sys.argv[1]
if not os.path.exists(path):
    with tempfile.NamedTemporaryFile(mode="w", dir=os.path.dirname(path)) as tmp:
        tmp.write(secrets.token_hex(32))
        tmp.flush()
        try:
            os.link(tmp.name, path)
        except FileExistsError:
            pass
PYTOKEN
  JAVACAM_WORKER_TOKEN=$(cat "$RUN_DIR/worker-token")
  export JAVACAM_WORKER_TOKEN
  source "$JAVACAM_CONFIG_FILE"
  : "${MYSQL_PASSWORD:?Missing MySQL password}" "${MYSQL_ROOT_PASSWORD:?Missing MySQL root password}"
  export MYSQL_DATABASE MYSQL_USER MYSQL_PORT KESEARCH_PORT PAGEINDEX_PORT BACKEND_PORT FRONTEND_PORT
  export LOCAL_UID="$(id -u)" LOCAL_GID="$(id -g)"
  export NO_PROXY="127.0.0.1,localhost,${NO_PROXY:-}" no_proxy="127.0.0.1,localhost,${no_proxy:-}"
}

use_tools() {
  local tools_dir="$HOME/.local/share/java-cam"
  if [[ -z ${JAVA_HOME:-} && -x "$tools_dir/jdk-21.0.13.1/bin/javac" ]]; then
    export JAVA_HOME="$tools_dir/jdk-21.0.13.1"
  fi
  if [[ -n ${JAVA_HOME:-} ]]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
  if [[ -x "$tools_dir/node/bin/node" ]]; then export PATH="$tools_dir/node/bin:$PATH"; fi
  if ! javac -version 2>&1 | grep -Eq '^javac 21([.]|$)'; then
    echo "Chat2Flow requires a Java 21 JDK. Set JAVA_HOME to its installation." >&2; return 1
  fi
  if ! node -e "const [a,b,c]=process.versions.node.split('.').map(Number); if (!process.release.lts || a !== 24 || b < 22 || (b === 22 && c < 1)) process.exit(1)"; then
    echo "Chat2Flow requires Node.js 24 LTS, version 24.22.1 or newer in the 24.x line." >&2; return 1
  fi
  command -v npm >/dev/null
}
