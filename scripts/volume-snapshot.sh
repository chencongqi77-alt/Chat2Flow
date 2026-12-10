#!/usr/bin/env bash
# Offline, matched snapshot of business rows, pending messages and shared files.
set -euo pipefail
umask 077
action=$1
dest=$(realpath -m "$2")
project=$3
runtime=$(realpath "$4")
helper=${REDIS_IMAGE:-redis:8.2.3-alpine@sha256:08ad0b1d280850169a790dba1393ff7a90aef951fc19632cf4d3ce4f78e679ba}
if [[ -n $(docker ps -q --filter "label=com.docker.compose.project=$project") ]]; then
  echo 'Stop this Compose project and its local development processes before snapshot/restore.' >&2
  exit 1
fi
for name in backend frontend; do
  if [[ -r "$runtime/dev/$name.pid" ]]; then
    read -r number birth < "$runtime/dev/$name.pid"
    if [[ $number =~ ^[0-9]+$ && -r /proc/$number/stat && $birth == "$(awk '{print $22}' "/proc/$number/stat")" ]]; then
      echo "Stop local $name before snapshot/restore." >&2; exit 1
    fi
  fi
done
case "$dest/" in "$runtime/"*) echo 'Choose a backup path outside the runtime directory.' >&2; exit 1;; esac
volumes=(mysql-data)
if [[ $action == backup ]]; then
  if docker volume inspect "${project}_rabbit-data" >/dev/null 2>&1; then volumes+=(rabbit-data); fi
elif [[ -f "$dest/rabbit-data.tgz" ]]; then
  volumes+=(rabbit-data)
fi
directories=(kesearch pageindex)
if [[ $action == backup ]]; then
  [[ ! -e $dest ]] || { echo 'Backup destination exists.' >&2; exit 1; }
  mkdir -p "$(dirname "$dest")"
  stage=$(mktemp -d "$(dirname "$dest")/.chat2flow-backup.XXXXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  for v in "${volumes[@]}"; do
    docker volume inspect "${project}_$v" >/dev/null
    docker run --rm --network none --user 0 --entrypoint tar -v "${project}_$v:/source:ro" "$helper" czf - -C /source . > "$stage/$v.tgz"
  done
  for d in "${directories[@]}"; do tar -C "$runtime/$d" -czf "$stage/$d.tgz" .; done
  (cd "$stage" && sha256sum -- *.tgz > SHA256SUMS)
  mv -T "$stage" "$dest"
else
  # Only accept the known archive set, with every file bound to its checksum.
  for item in "${volumes[@]}" "${directories[@]}"; do
    [[ -s "$dest/$item.tgz" ]] && grep -Eq "^[0-9a-f]{64}  $item[.]tgz$" "$dest/SHA256SUMS" || {
      echo "Incomplete snapshot: $item" >&2; exit 1;
    }
  done
  (cd "$dest" && sha256sum --check SHA256SUMS)
  # Validate every destination before writing any of them.
  for d in "${directories[@]}"; do
    [[ -z $(find "$runtime/$d" -mindepth 1 -print -quit) ]] || { echo "$d must be empty" >&2; exit 1; }
  done
  # A pre-RabbitMQ snapshot must also start with an empty destination broker.
  for v in mysql-data rabbit-data; do
    if docker volume inspect "${project}_$v" >/dev/null 2>&1; then
      docker run --rm --network none --user 0 --entrypoint sh -v "${project}_$v:/dest:ro" "$helper" -ec 'test -z "$(ls -A /dest)"'
    fi
  done
  for v in "${volumes[@]}"; do
    docker volume create --label "com.docker.compose.project=$project" --label "com.docker.compose.volume=$v" "${project}_$v" >/dev/null
    docker run --rm -i --network none --user 0 --entrypoint tar -v "${project}_$v:/dest" "$helper" xzpf - -C /dest < "$dest/$v.tgz"
  done
  for d in "${directories[@]}"; do tar --no-same-owner -xzf "$dest/$d.tgz" -C "$runtime/$d"; done
fi
