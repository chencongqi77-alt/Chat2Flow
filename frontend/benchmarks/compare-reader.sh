#!/usr/bin/env bash
# Build the historical revision and current working frontend separately; benchmark a single demo.
set -euo pipefail
project=$(cd "$(dirname "$0")/../.." && pwd)
revision=${BASE_REVISION:-30237734e0925533b8e8106096dac340cfe434d3}
output=${1:?Usage: compare-reader.sh OUTPUT_DIRECTORY [cycles]}
cycles=${2:-30}
mkdir -p "$output"
output=$(cd "$output" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/baseline" "$scratch/after/frontend"
git -C "$project" archive "$revision" frontend | tar -x -C "$scratch/baseline"
tar -C "$project/frontend" --exclude=node_modules --exclude=dist --exclude=test-results --exclude=playwright-report -cf - . |
  tar -x -C "$scratch/after/frontend"
for version in baseline after; do
  ln -s "$project/reference" "$scratch/$version/reference"
  ln -s "$project/data" "$scratch/$version/data"
  (
    cd "$scratch/$version/frontend"
    npm ci --no-audit --no-fund
    npm run build
  )
done
cd "$scratch/after/frontend"
npx --no-install playwright install --only-shell chromium
for version in baseline after; do
  node benchmarks/reader.mjs "$scratch/$version/frontend/dist" "$output/frontend-$version.json" "$cycles"
done
