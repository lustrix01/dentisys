#!/usr/bin/env bash
# Waits for one agy-handoff.ps1 run to end, so Main is woken when it does (no polling).
# Start it right after the driver starts in its Terminal tab:
#   bash .agents/scripts/agy-wait.sh build <tag>   (or readiness / learn; <tag> isolates parallel runs)
#   bash .agents/scripts/agy-wait.sh build         (legacy untagged single-run form)
# Exit 0: the driver wrote a new [<tag>-]<phase>-<stamp>.response.md (its last step); read the summary in the tab.
# Exit 1: agy.exe is not running and no result came (quota refusal, startup error, or the run died).
phase="${1:?phase: readiness, build or learn}"
tag="${2:-}"
dir="${TEMP:-/tmp}/agy-handoff"
mark="$(mktemp)"
trap 'rm -f "$mark"' EXIT
start=$(date +%s)
mkdir -p "$dir"
if [ -n "$tag" ]; then
  pattern="${tag}-${phase}-*.response.md"
  label="${tag}/${phase}"
else
  pattern="${phase}-*.response.md"
  label="${phase}"
fi
result() { find "$dir" -maxdepth 1 -name "$pattern" -newer "$mark" 2>/dev/null | head -1; }
while true; do
  r=$(result); [ -n "$r" ] && { echo "AGY $label ENDED: $r"; exit 0; }
  # Give the driver 2 min to pass its quota and Docker checks and start agy.exe.
  if [ $(( $(date +%s) - start )) -gt 120 ] && ! tasklist 2>/dev/null | grep -qi '^agy.exe'; then
    sleep 60; r=$(result); [ -n "$r" ] && { echo "AGY $label ENDED: $r"; exit 0; }
    echo "AGY $label: agy.exe is not running and no result file came. Read the run's Terminal tab."; exit 1
  fi
  sleep 30
done
