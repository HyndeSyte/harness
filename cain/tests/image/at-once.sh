# Sourced by c1.sh.
# at_once <how many> <case>...: runs every case (a function and its arguments, in one string) in its own
# subshell, that many at once, and prints each one's whole output when it ends. After a failure no more
# are started, those running finish, and the script ends red with the failed ones named.
at_once() {
  local most="$1" folder i=0 c pid rc; shift
  local -A name=() log=(); local failed=()
  folder="$(mktemp -d)"
  while [ "$#" -gt 0 ] || [ "${#name[@]}" -gt 0 ]; do
    if [ "$#" -gt 0 ] && [ "${#name[@]}" -lt "$most" ] && [ "${#failed[@]}" = 0 ]; then
      c="$1"; shift; i=$((i + 1))
      # shellcheck disable=SC2086 # a case is a function and its arguments
      ( $c ) > "$folder/$i" 2>&1 < /dev/null &
      name[$!]="$c"; log[$!]="$folder/$i"
      continue
    fi
    [ "${#name[@]}" -gt 0 ] || break   # a case failed and the rest were not started
    pid=""; rc=0; wait -n -p pid "${!name[@]}" || rc=$?
    [ -n "$pid" ] || { cat "${log[@]}"; echo "FAIL: lost track of: ${name[*]}" >&2; exit 1; }
    cat "${log[$pid]}"
    [ "$rc" = 0 ] || { failed+=("${name[$pid]} (exit $rc)"); echo "FAIL: ${name[$pid]} (exit $rc)"; }
    unset "name[$pid]" "log[$pid]"
  done
  rm -rf "$folder"
  [ "${#failed[@]}" = 0 ] || { echo "FAIL: ${failed[*]}; $# more cases not started" >&2; exit 1; }
}
