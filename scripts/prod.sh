#!/usr/bin/env bash
set -euo pipefail
CHAT2FLOW_MODE=prod
source "$(dirname "$0")/env.sh"
action=${1:-}
case "$action" in init|doctor|build|pull|up|update|down|status|logs|backup|restore|compose|save-images|load-images) ;;
  *) echo 'Usage: prod.sh init|doctor|build|pull|up|update|down|status|logs|backup DIR|restore DIR|compose ARGS|save-images FILE|load-images FILE' >&2; exit 2 ;;
esac
shift
init_env "$action"
files=(-f compose.yaml -f compose.production.yaml)
case ${DEPLOY_MODE:-source} in images) files+=(-f compose.images.yaml) ;; source) ;; *) echo 'Invalid DEPLOY_MODE' >&2; exit 2 ;; esac
if [[ ${LOW_RESOURCE:-0} == 1 ]]; then files+=(-f compose.small.yaml); fi
stack() { docker compose -p "$PROJECT_NAME" --env-file "$JAVACAM_CONFIG_FILE" "${files[@]}" "$@"; }
case "$action" in init|doctor|status|logs|compose) ;;
  *)
    exec 9>"$RUN_DIR/dev.lock"
    flock 9
    locations=$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT_NAME" --format '{{.Label "com.docker.compose.project.working_dir"}}')
    while IFS= read -r location; do
      if [[ -n $location && $location != "$PROJECT_DIR" ]]; then echo "Project $PROJECT_NAME belongs to $location" >&2; exit 1; fi
    done <<< "$locations"
    source scripts/local-process.sh
    if owned backend || owned frontend; then echo 'Stop local development processes before using this runtime.' >&2; exit 1; fi
    ;;
esac
build_images() {
  [[ ${DEPLOY_MODE:-source} == source ]] || { echo 'Use pull with DEPLOY_MODE=images.' >&2; return 2; }
  if [[ ${LOW_RESOURCE:-0} != 1 || $# -gt 0 ]]; then stack build "$@"; return; fi
  local service
  while read -r service; do
    case "$service" in web|backend|kesearch|pageindex) stack build "$service" ;; esac
  done < <(stack config --services)
}
start() {
  if [[ ",${COMPOSE_PROFILES:-}," == *,mineru-fallback,* ]]; then mkdir -p "$JAVACAM_RUNTIME_DIR/kesearch/.runtime"; fi
  python3 scripts/install-demo-readings.py --workspace "$JAVACAM_RUNTIME_DIR/kesearch/workspace"
  stack up -d --no-build --wait --wait-timeout 300 "$@"
}
case "$action" in
  init) echo "Configuration: $JAVACAM_CONFIG_FILE" ;;
  doctor) stack config --quiet && python3 scripts/doctor.py ;;
  build) build_images "$@" ;;
  pull) stack pull "$@" ;;
  up) start "$@" ;;
  update) if [[ ${DEPLOY_MODE:-source} == images ]]; then stack pull; else build_images; fi; start "$@" ;;
  down) stack --profile '*' down "$@" ;;
  status) stack --profile '*' ps "$@" ;;
  logs) stack logs --tail=100 "$@" ;;
  compose) stack "$@" ;;
  save-images)
    [[ $# == 1 && ! -e $1 ]] || { echo 'Choose a new archive path.' >&2; exit 2; }
    mapfile -t images < <(stack config --images | sort -u)
    docker image save -o "$1" "${images[@]}" ;;
  load-images) [[ $# == 1 ]] && docker image load -i "$1" ;;
  backup|restore)
    [[ $# == 1 ]] || { echo "$action needs a directory" >&2; exit 2; }
    bash scripts/volume-snapshot.sh "$action" "$1" "$PROJECT_NAME" "$JAVACAM_RUNTIME_DIR" ;;
esac
