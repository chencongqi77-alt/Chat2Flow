# Shared by development processes and the optional host-side MinerU CDN reader.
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
