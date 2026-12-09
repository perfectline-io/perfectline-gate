#!/usr/bin/env bash
# Warn (never block) when a staged source file grows past MAX_FILE_LINES.
# A nudge to split by concern while the file is open, not a gate: fallow's
# health check is the one that fails on genuinely oversized functions.
set -euo pipefail

MAX_FILE_LINES="${MAX_FILE_LINES:-300}"
WARNED=0

for file in "$@"; do
  git cat-file -e ":$file" 2>/dev/null || continue
  lines=$(git show ":$file" | wc -l | tr -d ' ')
  if [ "$lines" -gt "$MAX_FILE_LINES" ]; then
    echo "WARNING: $file has $lines lines (soft limit: $MAX_FILE_LINES)"
    WARNED=1
  fi
done

if [ "$WARNED" -eq 1 ]; then
  echo "Consider splitting large files by concern."
fi

exit 0
