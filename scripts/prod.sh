#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
action=${1:-}
case "$action" in init|up|down|status|backup|restore|compose) ;; *) echo 'Usage: scripts/prod.sh init|up|down|status|backup DIR|restore DIR|compose ARGS...' >&2; exit 2;; esac
shift
init_env "$action"
source "$PROJECT_DIR/scripts/local-process.sh"
case "$action" in
  up|down|backup|restore)
    exec 9>"$RUN_DIR/dev.lock"
    flock 9
    locations=$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT_NAME" \
      --format '{{.Label "com.docker.compose.project.working_dir"}}')
    while IFS= read -r location; do
      if [[ -n $location && $location != "$PROJECT_DIR" ]]; then
        echo "Project $PROJECT_NAME belongs to $location" >&2; exit 1
      fi
    done <<< "$locations"
    if owned backend || owned frontend; then
      echo 'Stop local Java/Vite with scripts/dev.sh down before switching this runtime to production.' >&2; exit 1
    fi
    ;;
esac
# Extra credentials are separate so upgrading never rewrites an existing .env.
for credential in rabbit-password grafana-password; do
  python3 - "$RUN_DIR/$credential" <<'PY'
import os, secrets, sys, tempfile
from pathlib import Path
path = Path(sys.argv[1])
with tempfile.NamedTemporaryFile(dir=path.parent) as tmp:
    tmp.write(secrets.token_hex(32).encode())
    tmp.flush()
    try:
        os.link(tmp.name, path)
    except FileExistsError:
        pass
PY
done
export RABBITMQ_PASSWORD="${RABBITMQ_PASSWORD:-$(cat "$RUN_DIR/rabbit-password")}"
export GRAFANA_PASSWORD="${GRAFANA_PASSWORD:-$(cat "$RUN_DIR/grafana-password")}"
stack() {
  docker compose -p "$PROJECT_NAME" --env-file "$JAVACAM_CONFIG_FILE" -f compose.yaml -f compose.production.yaml "$@"
}
case "$action" in
  init) echo "Configuration: $JAVACAM_CONFIG_FILE" ;;
  up)
    "$PROJECT_DIR/scripts/fetch-python-refs.sh"
    if [[ ${JAVACAM_ONLINE_PROCESSING:-0} == 1 ]] && ! owned mineru-result; then
      start_local mineru-result "$PROJECT_DIR" "" python3 "$PROJECT_DIR/scripts/mineru_result.py"
    fi
    python3 scripts/install-demo-readings.py --workspace "$JAVACAM_RUNTIME_DIR/kesearch/workspace"
    stack up -d --build --wait --wait-timeout 300 "$@"
    ;;
  down) stack --profile '*' down "$@"; stop_local mineru-result ;;
  status) stack --profile '*' ps "$@" ;;
  compose) stack "$@" ;;
  backup|restore)
    [[ $# == 1 ]] || { echo "$action needs a directory" >&2; exit 2; }
    bash scripts/volume-snapshot.sh "$action" "$1" "$PROJECT_NAME" "$JAVACAM_RUNTIME_DIR"
    ;;
esac
