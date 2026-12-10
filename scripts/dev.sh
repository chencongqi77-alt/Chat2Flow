#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
set +m

usage() {
  printf '%s\n' 'Chat2Flow local development' '  scripts/dev.sh init | up [--pageindex] | status | down' >&2
  exit 2
}
cmd=${1:-}
case "$cmd" in
  init|status|down) [[ $# == 1 ]] || usage ;;
  up) [[ $# == 1 || ( $# == 2 && $2 == --pageindex ) ]] || usage ;;
  *) usage ;;
esac
init_env "$cmd"
[[ $cmd != init ]] || exit 0

source "$PROJECT_DIR/scripts/local-process.sh"

if [[ $cmd != status ]]; then exec 9>"$RUN_DIR/dev.lock"; flock 9; fi
# Compose project names are shared by every checkout on the same daemon.
locations=$(docker ps -a --filter label=com.docker.compose.project="$PROJECT_NAME" \
  --format '{{.Label "com.docker.compose.project.working_dir"}}')
while IFS= read -r location; do
  if [[ -n $location && $location != "$PROJECT_DIR" ]]; then
    echo "The Chat2Flow containers belong to $location. Use that checkout." >&2; exit 1
  fi
done <<< "$locations"
case "$cmd" in
  status)
    printf '%s\n' 'Chat2Flow service status'
    compose --profile '*' ps
    curl --noproxy '*' -fsS "http://127.0.0.1:$BACKEND_PORT/api/status" | python3 -m json.tool ;;
  down)
    stop_local frontend; stop_local backend
    compose --profile '*' down
    ;;
  up)
    use_tools
    export CHAT2FLOW_CATALOG_DIR="$PROJECT_DIR/data/SurveyLibrary"
    if [[ ",${COMPOSE_PROFILES:-}," == *,mineru-fallback,* ]]; then mkdir -p "$JAVACAM_RUNTIME_DIR/kesearch/.runtime"; fi
    for catalog_file in data/SurveyLibrary/{index,taxonomy}.json; do
      [[ -s $catalog_file ]] || { echo "Missing platform catalogue: $catalog_file" >&2; exit 1; }
    done
    profiles=()
    if [[ ${2:-} == --pageindex ]]; then
      profiles=(--profile pageindex)
    fi
    if [[ ${DEV_TASK_TRANSPORT:-local} == rabbit ]]; then profiles+=(--profile broker); fi
    [[ $FRONTEND_PORT != "$BACKEND_PORT" ]] || { echo "Use different frontend and backend ports." >&2; exit 1; }
    python3 scripts/install-demo-readings.py --workspace "$JAVACAM_RUNTIME_DIR/kesearch/workspace"
    compose "${profiles[@]}" up -d --build --wait --wait-timeout 180
    if [[ ${2:-} != --pageindex ]]; then compose --profile pageindex stop pageindex; fi
    stop_local frontend; stop_local backend
    python3 - "$BACKEND_PORT" "$FRONTEND_PORT" <<'PY'
import socket, sys
for port in sys.argv[1:]:
    with socket.socket() as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", int(port)))
        except OSError as exc:
            sys.exit(f"Local port {port} is unavailable: {exc}")
PY
    (cd backend && ./maven -q -B package)
    (
      cd frontend
      deps_hash=$(sha256sum package-lock.json package.json | sha256sum)
      if [[ ! -x node_modules/.bin/vite || $deps_hash != "$(cat node_modules/.chat2flow-deps 2>/dev/null)" ]]; then
        npm ci --no-audit --no-fund
        echo "$deps_hash" >node_modules/.chat2flow-deps
      fi
      npm run build
    )
    # Keep the running Spring Boot nested jars stable during subsequent Maven builds.
    cp backend/target/java-cam.jar "$RUN_DIR/java-cam-runtime.jar"
    export MYSQL_PASSWORD GITHUB_TOKEN JAVACAM_DATA_DIR="$JAVACAM_RUNTIME_DIR/kesearch"
    export JAVACAM_TASK_TRANSPORT="${DEV_TASK_TRANSPORT:-local}" RABBITMQ_USER=chat2flow RABBITMQ_HOST=127.0.0.1 RABBITMQ_PORT="${RABBITMQ_DEV_PORT:-5673}"
    start_local backend backend "http://127.0.0.1:$BACKEND_PORT/api/status" env -u DEBUG java -jar "$RUN_DIR/java-cam-runtime.jar"
    export -n MYSQL_PASSWORD GITHUB_TOKEN
    if ! start_local frontend frontend "http://127.0.0.1:$FRONTEND_PORT/" node node_modules/vite/bin/vite.js; then
      stop_local frontend; stop_local backend; exit 1
    fi
    ;;
esac
