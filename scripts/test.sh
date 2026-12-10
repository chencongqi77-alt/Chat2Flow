#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
init_env
use_tools
"$PROJECT_DIR/scripts/dev.sh" up --pageindex
# Each test invocation owns its cache and exercises commit/rollback against real Redis.
redis_id=$(docker run -d --rm -p 127.0.0.1::6379 redis:8.2.3-alpine@sha256:08ad0b1d280850169a790dba1393ff7a90aef951fc19632cf4d3ce4f78e679ba)
trap 'docker stop "$redis_id" >/dev/null' EXIT
redis_port=$(docker port "$redis_id" 6379/tcp)
(cd backend && MYSQL_PASSWORD="$MYSQL_PASSWORD" JAVACAM_DB_TEST=1 JAVACAM_REDIS_TEST=1 \
  SPRING_DATA_REDIS_PORT="${redis_port##*:}" ./maven -q -B test)

# Run the in-tree package's own tests against the worker's locked dependencies.
worker_image=$(compose config --images kesearch)
docker run --rm --network none -v "$PROJECT_DIR/services/kesearch/Deal_survey:/src:ro" "$worker_image" \
  python -m unittest discover -v -s /src/test -t /src

for service in kesearch pageindex; do
  image=$(compose --profile pageindex config --images "$service")
  docker run --rm --network none "$image" python -m unittest discover -v -p 'test_*.py'
  compose --profile pageindex exec -T "$service" python -c "import tempfile; tempfile.TemporaryFile(dir='/data').close()"
done

python3 - <<'PY'
import json, os
from urllib.request import ProxyHandler, build_opener

client = build_opener(ProxyHandler({}))
def fetch(port, path):
    with client.open(f"http://127.0.0.1:{port}{path}", timeout=12) as response:
        return response.read()

java = json.loads(fetch(os.environ["BACKEND_PORT"], "/api/status"))
proxied = json.loads(fetch(os.environ["FRONTEND_PORT"], "/api/status"))
assert java == proxied, (java, proxied)
db = java["database"]
assert db["status"] == "up" and db["database"] == os.environ["MYSQL_DATABASE"] and db["version"], db
for service in ("kesearch", "pageindex"):
    direct = json.loads(fetch(os.environ[f"{service.upper()}_PORT"], "/health"))
    assert direct["module"] and direct["service"] == service and direct["status"] == "up"
    assert all(java[service][key] == direct[key] for key in ("service", "status", "module", "version"))
print(json.dumps(java, ensure_ascii=False))
PY

cd frontend
pw_libs="$HOME/.local/share/java-cam/playwright-libs/usr/lib/x86_64-linux-gnu"
if [[ -d $pw_libs ]]; then export LD_LIBRARY_PATH="$pw_libs${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; fi
npx --no-install playwright install --only-shell chromium
DATA_DIR="${DATA_DIR:-$JAVACAM_RUNTIME_DIR/kesearch}" REQUIRE_PAGEINDEX=1 npm run test:e2e -- "$@"
