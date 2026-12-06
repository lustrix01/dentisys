#!/usr/bin/env bash
# Waits until a command running in a Terminal panel tab has finished, so Claude is woken once instead of
# re-reading the tab (a release wait-deploy + demo-test took 19 read_terminal round trips, 2026-12-06).
# The tab's command writes to a log and ends by appending an end marker, e.g. (one line, no variables):
#   pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\demo-vps.ps1 wait-deploy <sha> *> .git\demo-release.log; pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\demo-test.ps1 *>> .git\demo-release.log; 'WAIT-LOG-END' >> .git\demo-release.log
# Then start this with Bash run_in_background:
#   bash scripts/wait-log.sh .git/demo-release.log [marker=WAIT-LOG-END] [timeout seconds=1800]
# Exit 0: the marker appeared; the last 20 lines are printed (read pass/fail from them).
# Exit 2: timeout. The log lives in .git/ so it is never committed or hashed by the pass stamps.
log="${1:?log file}"
marker="${2:-WAIT-LOG-END}"
timeout="${3:-1800}"
start=$(date +%s)
while :; do
  if [ -f "$log" ] && tr -d '\000\r' < "$log" | grep -q "$marker"; then
    tr -d '\000\r' < "$log" | grep -v "$marker" | tail -n 20
    exit 0
  fi
  if [ $(( $(date +%s) - start )) -ge "$timeout" ]; then
    echo "wait-log: no '$marker' in $log after ${timeout}s"
    [ -f "$log" ] && tr -d '\000\r' < "$log" | tail -n 20
    exit 2
  fi
  sleep 5
done
