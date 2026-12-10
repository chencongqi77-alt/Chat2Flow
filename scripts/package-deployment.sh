#!/usr/bin/env bash
# Assemble only the files used by image-mode deployments.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# == 3 ]] || { echo 'Usage: package-deployment.sh IMAGE_PREFIX VERSION NEW_ARCHIVE' >&2; exit 2; }
prefix=$1 version=$2 archive=$(realpath -m "$3")
[[ $prefix =~ ^[a-z0-9][a-z0-9./:_-]*$ && $version =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ && ! -e $archive ]]
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
dest="$stage/chat2flow"
mkdir -p "$dest"
files=(compose.yaml compose.production.yaml compose.images.yaml compose.small.yaml .env.example deploy
       docs/{deployment,upstream,refactoring-report,architecture,task-protocol}.md docs/architecture.drawio docs/evidence/production-refactoring-20261210.json vendor/pageindex/{LICENSE,README.md}
       scripts/{config.py,doctor.py,env.sh,prod.sh,local-process.sh,volume-snapshot.sh,install-demo-readings.py}
       data/SurveyLibrary/{README.md,index.json,taxonomy.json,manifest.tsv,demo-readings}
       data/SurveyLibrary/papers/{2311.05232v2,2601.17717v3,2604.15951v2}.pdf)
cp -r --parents "${files[@]}" "$dest"
sed -i -e 's/^DEPLOY_MODE=.*/DEPLOY_MODE=images/' -e "s|^CHAT2FLOW_IMAGE_PREFIX=.*|CHAT2FLOW_IMAGE_PREFIX=$prefix|" \
       -e "s|^CHAT2FLOW_VERSION=.*|CHAT2FLOW_VERSION=$version|" "$dest/.env.example"
# A distributor may embed only these non-secret image references in an offline bundle.
for key in MYSQL_IMAGE REDIS_IMAGE RABBITMQ_IMAGE PROMETHEUS_IMAGE GRAFANA_IMAGE; do
  ref=${!key:-}
  if [[ -n $ref ]]; then
    [[ $ref =~ ^[a-zA-Z0-9][a-zA-Z0-9._/@:-]*$ ]] || { echo "Invalid $key image reference" >&2; exit 2; }
    sed -i "s|^$key=.*|$key=$ref|" "$dest/.env.example"
  fi
done
tar -czf "$archive" -C "$stage" chat2flow
