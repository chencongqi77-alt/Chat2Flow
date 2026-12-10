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

verify_checkout() {
  local repo=$1 commit=$2
  if [[ $(git -C "reference/$repo" rev-parse HEAD 2>/dev/null) != "$commit" ]]; then
    echo "Python build requires reference/$repo at $commit (see docs/upstream.md)." >&2
    return 1
  fi
}

exec 9>"$RUN_DIR/dev.lock"
flock 9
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
    compose --profile pageindex ps
    curl --noproxy '*' -fsS "http://127.0.0.1:$BACKEND_PORT/api/status" | python3 -m json.tool ;;
  down)
    stop_local frontend; stop_local backend
    compose --profile pageindex down
    stop_local mineru-result ;;
  up)
    use_tools
    for catalog_file in data/SurveyLibrary/{index,taxonomy}.json; do
      [[ -s $catalog_file ]] || { echo "Missing platform catalogue: $catalog_file" >&2; exit 1; }
    done
    verify_checkout KESearch 87fe6e5646bf29fa301292d56972a667773ad41a
    profiles=()
    if [[ ${2:-} == --pageindex ]]; then
      verify_checkout PageIndex d6b4a0a3344f1d4e525ee19f8ce9608a8626beae
      profiles=(--profile pageindex)
    fi
    [[ $FRONTEND_PORT != "$BACKEND_PORT" ]] || { echo "Use different frontend and backend ports." >&2; exit 1; }
    python3 scripts/install-demo-readings.py --workspace "$JAVACAM_RUNTIME_DIR/kesearch/workspace"
    stop_local mineru-result
    if [[ ${JAVACAM_ONLINE_PROCESSING:-0} == 1 ]]; then
      start_local mineru-result "$PROJECT_DIR" "" python3 "$PROJECT_DIR/scripts/mineru_result.py"
    fi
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
    start_local backend backend "http://127.0.0.1:$BACKEND_PORT/api/status" env -u DEBUG java -jar "$RUN_DIR/java-cam-runtime.jar"
    export -n MYSQL_PASSWORD GITHUB_TOKEN
    if ! start_local frontend frontend "http://127.0.0.1:$FRONTEND_PORT/" node node_modules/vite/bin/vite.js; then
      stop_local frontend; stop_local backend; exit 1
    fi
    ;;
esac
