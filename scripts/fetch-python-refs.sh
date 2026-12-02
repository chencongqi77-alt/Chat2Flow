#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p reference data/dev
exec 9>data/dev/fetch-refs.lock
flock 9

fetch_ref() (
  local name=$1 url=$2 commit=$3 dest="reference/$1" stage
  if [[ -e $dest ]]; then
    [[ $(git -C "$dest" rev-parse HEAD 2>/dev/null) == "$commit" ]] || {
      echo "Existing $dest differs from the required revision. See docs/upstream.md." >&2
      exit 1
    }
    echo "Using $dest at $commit"
    return
  fi
  stage=$(mktemp -d "reference/.$name.XXXXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  git -C "$stage" init -q
  git -C "$stage" remote add origin "$url"
  if [[ $name == KESearch ]]; then
    # Refuse a mirror that would silently ignore --filter and send all PDF blobs.
    offers=$(GIT_TRACE_PACKET=1 git -c protocol.version=2 ls-remote "$url" HEAD 2>&1)
    grep -Eq 'fetch=[^[:cntrl:]]* filter([[:space:]]|$)' <<< "$offers" || {
      echo "The Chat2Flow upstream must support filtered fetch." >&2; exit 1
    }
    git -C "$stage" config remote.origin.promisor true
    git -C "$stage" config remote.origin.partialclonefilter blob:none
    git -C "$stage" fetch -q --no-tags --filter=blob:none --depth 1 origin "$commit"
    git -C "$stage" ls-tree -r --name-only FETCH_HEAD -- Deal_survey SurveyLibrary |
      grep -E '^Deal_survey/(README\.md|\.gitignore|pyproject\.toml|prepare\.py|server\.py|settings\.py|start\.cmd|src/deal_survey/[^/]+\.py|src/deal_survey/web/[^/]+\.(css|js|html)|test/[^/]+\.py)$|^SurveyLibrary/(README\.md|index\.json|taxonomy\.json)$' |
      sed 's,^,/,' | git -C "$stage" sparse-checkout set --no-cone --stdin
  else
    git -C "$stage" fetch -q --no-tags --depth 1 origin "$commit"
  fi
  git -C "$stage" checkout -q -B main "$commit"
  mv -T "$stage" "$dest"
  echo "Prepared $dest at $commit"
)

fetch_ref KESearch https://github.com/chencongqi77-alt/Chat2Flow.git 87fe6e5646bf29fa301292d56972a667773ad41a
fetch_ref PageIndex https://github.com/VectifyAI/PageIndex.git d6b4a0a3344f1d4e525ee19f8ce9608a8626beae
