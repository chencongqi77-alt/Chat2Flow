# Bootstrap only. Application settings are interpreted by Compose, never sourced as shell.
PROJECT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$PROJECT_DIR"

compose() {
  docker compose --project-name "$PROJECT_NAME" --file "$PROJECT_DIR/compose.yaml" --env-file "$JAVACAM_CONFIG_FILE" "$@"
}

init_env() {
  local action=${1:-up} mode=${CHAT2FLOW_MODE:-dev} settings legacy_config create=0
  local legacy_root="$PROJECT_DIR/data" legacy=0
  case "$action" in init|up|restore) create=1 ;; esac
  legacy_config="${JAVACAM_RUNTIME_DIR:-$legacy_root}/dev/local-config"
  if [[ -f $legacy_config || ( -f .env && ! -e .env.dev && -f "$legacy_root/dev/worker-token" ) ]]; then legacy=1; fi
  if [[ -z ${JAVACAM_CONFIG_FILE:-} ]]; then
    JAVACAM_CONFIG_FILE="$PROJECT_DIR/.env"
    if [[ $mode == dev && ( -e .env.dev || $legacy == 0 ) ]]; then
      JAVACAM_CONFIG_FILE="$PROJECT_DIR/.env.dev"
    elif [[ ! -e .env && -e $legacy_config ]]; then
      JAVACAM_CONFIG_FILE="$legacy_config"
    fi
  fi
  JAVACAM_CONFIG_FILE=$(realpath -m "$JAVACAM_CONFIG_FILE")
  export JAVACAM_CONFIG_FILE
  if [[ ! -f $JAVACAM_CONFIG_FILE ]]; then
    (( create )) || { echo 'Configuration missing. Run init first.' >&2; return 1; }
    python3 scripts/config.py init "$JAVACAM_CONFIG_FILE" "${JAVACAM_RUNTIME_DIR:-$legacy_root}/dev/local-config"
  fi
  settings=$(python3 scripts/config.py read "$JAVACAM_CONFIG_FILE") || return 1
  eval "$settings"
  if (( legacy )) && [[ ${COMPOSE_PROJECT_NAME:-java-cam} == java-cam ]] && docker volume inspect java-cam_mysql-data >/dev/null 2>&1; then
    PROJECT_NAME=java-cam
    : "${JAVACAM_RUNTIME_DIR:=$legacy_root}"
  else
    PROJECT_NAME=${COMPOSE_PROJECT_NAME:-chat2flow-$mode}
    : "${JAVACAM_RUNTIME_DIR:=$PROJECT_DIR/data/runtime/$mode}"
  fi
  JAVACAM_RUNTIME_DIR=$(realpath -m "$JAVACAM_RUNTIME_DIR")
  RUN_DIR="$JAVACAM_RUNTIME_DIR/dev"
  export JAVACAM_RUNTIME_DIR COMPOSE_PROJECT_NAME="$PROJECT_NAME"
  if (( create )); then
    (umask 077; mkdir -p "$RUN_DIR" "$JAVACAM_RUNTIME_DIR"/{documents,kesearch,pageindex})
  fi
  local item variable file
  local credentials=(JAVACAM_WORKER_TOKEN:worker-token MYSQL_PASSWORD:mysql-password MYSQL_ROOT_PASSWORD:mysql-root-password)
  if [[ $mode == prod ]]; then
    credentials+=(RABBITMQ_PASSWORD:rabbit-password GRAFANA_PASSWORD:grafana-password)
  elif [[ ${DEV_TASK_TRANSPORT:-local} == rabbit || ",${COMPOSE_PROFILES:-}," == *,broker,* ]]; then
    credentials+=(RABBITMQ_PASSWORD:rabbit-password)
  fi
  for item in "${credentials[@]}"; do
    variable=${item%:*}
    file="$RUN_DIR/${item#*:}"
    if [[ -z ${!variable:-} ]]; then
      if (( create )); then python3 scripts/config.py credential "$file"; fi
      [[ -s $file ]] || { echo "Missing $variable. Run init with the matching runtime directory." >&2; return 1; }
      printf -v "$variable" '%s' "$(cat "$file")"
    fi
    export "$variable"
  done
  export MYSQL_DATABASE="${MYSQL_DATABASE:-java_cam}" MYSQL_USER="${MYSQL_USER:-java_cam}"
  export MYSQL_PORT="${MYSQL_PORT:-3307}" KESEARCH_PORT="${KESEARCH_PORT:-8101}" PAGEINDEX_PORT="${PAGEINDEX_PORT:-8102}"
  export FRONTEND_PORT="${FRONTEND_PORT:-5173}" BACKEND_PORT="${BACKEND_PORT:-8080}"
  export WEB_PORT="${WEB_PORT:-$FRONTEND_PORT}" WEB_BIND="${WEB_BIND:-127.0.0.1}"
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
