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

# The PID plus Linux process start time identifies only the process we launched.
owned() {
  local record="$RUN_DIR/$1.pid" born
  [[ -r $record ]] && read -r pid born <"$record" &&
    [[ $pid =~ ^[0-9]+$ && -r /proc/$pid/stat ]] &&
    [[ "$(awk '{print $22}' "/proc/$pid/stat" 2>/dev/null)" == "$born" ]]
}

stop_local() {
  local name=$1 pid i
  if owned "$name"; then
    kill "$pid" 2>/dev/null || true
    for ((i=0; i<100; i++)); do
      if ! owned "$name" || [[ $(awk '{print $3}' "/proc/$pid/stat" 2>/dev/null) == Z ]]; then break; fi
      sleep 0.1
    done
    if owned "$name" && [[ $(awk '{print $3}' "/proc/$pid/stat" 2>/dev/null) != Z ]]; then
      echo "$name is still shutting down (PID $pid). Retry after it exits." >&2
      return 1
    fi
  fi
  rm -f "$RUN_DIR/$name.pid"
}

start_local() {
  local name=$1 directory=$2 url=$3 pid
  shift 3
  (cd "$directory" && exec setsid -- "$@" </dev/null >"$RUN_DIR/$name.log" 2>&1 9>&-) &
  pid=$!
  echo "$pid $(awk '{print $22}' "/proc/$pid/stat")" >"$RUN_DIR/$name.pid"
  for ((i=0; i<90; i++)); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    if [[ $name == mineru-result ]]; then
      if python3 "$PROJECT_DIR/scripts/mineru_result.py" --check; then
        echo "Chat2Flow MinerU host download socket ready"; return
      fi
    elif curl --noproxy '*' --max-time 8 -fsS -o /dev/null "$url" 2>/dev/null; then
      echo "Chat2Flow $name ready at $url"; return
    fi
    sleep 0.5
  done
  tail -30 "$RUN_DIR/$name.log" >&2
  echo "Chat2Flow $name failed to become ready" >&2; return 1
}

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
locations=$(docker ps -a --filter label=com.docker.compose.project=java-cam \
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
    python3 scripts/install-demo-readings.py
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
    (cd backend && ./mvnw -q -B clean package)
    (cd frontend && npm ci --no-audit --no-fund && npm run build)
    # Keep the running Spring Boot nested jars stable during subsequent Maven builds.
    cp backend/target/java-cam.jar "$RUN_DIR/java-cam-runtime.jar"
    export MYSQL_PASSWORD GITHUB_TOKEN
    start_local backend backend "http://127.0.0.1:$BACKEND_PORT/api/status" env -u DEBUG java -jar "$RUN_DIR/java-cam-runtime.jar"
    export -n MYSQL_PASSWORD GITHUB_TOKEN
    if ! start_local frontend frontend "http://127.0.0.1:$FRONTEND_PORT/" node node_modules/vite/bin/vite.js; then
      stop_local frontend; stop_local backend; exit 1
    fi
    ;;
esac
