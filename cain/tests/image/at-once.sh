# Sourced by c1.sh.
# at_once <how many> <case>...: runs every case (a function and its arguments, in one string) in its own
# subshell, that many at once, and prints each one's whole output when it ends. A case's last action is
# `finished`, which leaves its mark: a case that ends well without one fails. After a failure no more are
# started, those running finish, and the script ends red with the failed ones named. Past AT_ONCE_LIMIT_S
# the cases still running are ended, with what they left (left_running, if the caller has one), and named.
# Leaves the number of marks in at_once_passed.
finished() { : > "$case_mark"; }
at_once() {
  local most="$1" limit="${AT_ONCE_LIMIT_S:-1200}" folder i=0 c pid rc timer queue; shift
  local -A name=() log=() mark=(); local failed=()
  queue=$#
  [[ "$most" =~ ^[1-9][0-9]*$ ]] || { echo "FAIL: cases at once must be a whole number from 1, not '$most'" >&2; exit 1; }
  folder="$(mktemp -d)"
  sleep "$limit" > /dev/null 2>&1 < /dev/null &
  timer=$!
  while [ "$#" -gt 0 ] || [ "${#name[@]}" -gt 0 ]; do
    if [ "$#" -gt 0 ] && [ "${#name[@]}" -lt "$most" ] && [ "${#failed[@]}" = 0 ]; then
      c="$1"; shift; i=$((i + 1))
      echo "started: $c"
      set -m   # its own process group, so all of it can be ended
      # shellcheck disable=SC2086 # a case is a function and its arguments
      ( case_mark="$folder/$i.done"; $c ) > "$folder/$i" 2>&1 < /dev/null &
      set +m
      name[$!]="$c"; log[$!]="$folder/$i"; mark[$!]="$folder/$i.done"
      continue
    fi
    [ "${#name[@]}" -gt 0 ] || break   # a case failed and the rest were not started
    pid=""; rc=0; wait -n -p pid "$timer" "${!name[@]}" || rc=$?
    if [ -z "${pid:-}" ] || [ "$pid" = "$timer" ]; then
      for pid in "${!name[@]}"; do kill -TERM -- "-$pid" 2>/dev/null || true; done
      sleep 1
      for pid in "${!name[@]}"; do kill -KILL -- "-$pid" 2>/dev/null || true; done
      kill "$timer" 2>/dev/null || true
      if declare -F left_running > /dev/null; then left_running || true; fi
      for pid in "${!name[@]}"; do echo "--- ${name[$pid]}, not finished:"; cat "${log[$pid]}"; done
      [ "$rc" = 0 ] && c="not finished after $limit s" || c="lost track of (wait gave $rc)"
      echo "FAIL: $c: $(printf '%s; ' "${name[@]}")$# more cases not started" >&2
      exit 1
    fi
    cat "${log[$pid]}"
    [ "$rc" != 0 ] || [ -e "${mark[$pid]}" ] || rc="0, before its end"
    [ "$rc" = 0 ] || { failed+=("${name[$pid]} (exit $rc)"); echo "FAIL: ${name[$pid]} (exit $rc)"; }
    unset "name[$pid]" "log[$pid]" "mark[$pid]"
  done
  kill "$timer" 2>/dev/null || true
  at_once_passed="$(find "$folder" -name '*.done' | wc -l)"
  rm -rf "$folder"
  [ "${#failed[@]}" = 0 ] || { echo "FAIL: ${failed[*]}; $# more cases not started" >&2; exit 1; }
  [ "$at_once_passed" -eq "$queue" ] || { echo "FAIL: $at_once_passed of $queue cases reached their end" >&2; exit 1; }
}
