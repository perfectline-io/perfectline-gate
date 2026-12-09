#!/usr/bin/env bash
# Check every commit message in a range with the same rule as the commit-msg
# hook. This is how CI catches a commit made with --no-verify or LEFTHOOK=0.
#
#   check-commits.sh                  # origin/$BASE_BRANCH..HEAD, or all of HEAD
#   check-commits.sh origin/main..HEAD
#   COMMIT_RANGE=abc123..HEAD check-commits.sh
#
# Merge commits are skipped: they come from git or the forge, not a person.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
range="${1:-${COMMIT_RANGE:-}}"

if [ -z "$range" ]; then
  base="${BASE_BRANCH:-main}"
  if git rev-parse -q --verify "refs/remotes/origin/$base" >/dev/null; then
    range="origin/$base..HEAD"
  else
    # No remote base (a fresh clone of a template, or a local-only repo):
    # every commit on this branch is new.
    range="HEAD"
  fi
fi

if ! git rev-parse -q --verify HEAD >/dev/null; then
  echo "No commits yet: nothing to check."
  exit 0
fi

msg=$(mktemp)
trap 'rm -f "$msg"' EXIT

# Read the range before looping, so a range git can't resolve fails here.
# (Inside `done < <(git rev-list ...)` its error would be lost and the check
# would report "0 checked, all conventional".) The usual cause in CI is a
# shallow checkout: actions/checkout needs `fetch-depth: 0`.
if ! shas="$(git rev-list --no-merges "$range")"; then
  echo "" >&2
  echo "Can't list the commits in '$range'." >&2
  echo "Check the range. In CI, check out the full history (actions/checkout with fetch-depth: 0)." >&2
  exit 1
fi

checked=0
failed=0
while read -r sha; do
  [ -n "$sha" ] || continue
  checked=$((checked + 1))
  git log -1 --format=%B "$sha" >"$msg"
  if ! bash "$here/check-commit-msg.sh" "$msg" 2>/dev/null; then
    echo "NOT CONVENTIONAL: ${sha:0:12} $(head -1 "$msg")"
    failed=$((failed + 1))
  fi
done <<<"$shas"

if [ "$failed" -gt 0 ]; then
  echo ""
  echo "$failed of $checked commit(s) in $range have a non-conventional message."
  echo "Reword them (git rebase -i, 'reword'), then push again."
  echo "Format: <type>(<optional scope>)<optional !>: <description>"
  exit 1
fi
echo "Commit messages: $checked checked in $range, all conventional."
