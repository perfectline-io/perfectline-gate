#!/usr/bin/env bash
# Block commits that stage credentials.
#
# Reads the STAGED blob (git show :path), not the working-tree file: what gets
# committed is the index, and a key that was staged and then deleted from the
# working copy is still in the commit.
#
# Runs on every staged file (no glob in lefthook.yml), so a key pasted into a
# .md, .env or .txt is caught too.
#
# False positive? LEFTHOOK_EXCLUDE=secrets git commit ...
# CI runs this over `git ls-files`, so a bypass still has to survive review.
# A harmless long value can be let through in both: see ALLOWED_FILE.
set -euo pipefail

# Real-shaped tokens only: each pattern requires a realistic length, and the
# provider's prefix or a word that names a secret, so placeholders like
# `sk_test_123` in docs and tests pass.
PATTERNS=(
  'sk-ant-[A-Za-z0-9_-]{20,}'                 # Anthropic
  'sk-(proj|svcacct|admin)-[A-Za-z0-9_-]{20,}' # OpenAI
  '[sr]k_(test|live)_[A-Za-z0-9]{16,}'        # Stripe secret / restricted
  'whsec_[A-Za-z0-9]{24,}'                    # Stripe webhook secret
  'AKIA[A-Z0-9]{16}'                          # AWS access key id
  'gh[pousr]_[A-Za-z0-9]{36}'                 # GitHub token
  'github_pat_[A-Za-z0-9_]{60,}'              # GitHub fine-grained token
  'xox[abposr]-[A-Za-z0-9-]{10,}'             # Slack
  'AIza[0-9A-Za-z_-]{35}'                     # Google API key
  're_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}'       # Resend
  'npm_[A-Za-z0-9]{36}'                       # npm token
  '-----BEGIN [A-Z ]*PRIVATE KEY-----'        # PEM private key
)

# Any provider: 40 or more characters, in quotes or after an equals sign, at
# most 30 characters after token, secret or key. A value that goes on with a
# dot, slash or plus sign is a path or another kind of token, and passes.
LONG_VALUE='([Tt]oken|TOKEN|[Ss]ecret|SECRET|[Kk]ey|KEY).{0,30}["'\''`=][A-Za-z0-9_-]{40,}([^A-Za-z0-9_./+-]|$)'

# The exact values LONG_VALUE lets through, such as the commit hash of a model.
# They count for LONG_VALUE only, never for a pattern above. Gate guard protects
# this file, so a pull request that adds a value needs a person's /allow. If you
# move it, list its new place under "protected" in guard.config.json.
ALLOWED_FILE=scripts/hooks/allowed-values.txt

FOUND=0
FOUND_LONG=0

ANY=()
for pattern in "${PATTERNS[@]}" "$LONG_VALUE"; do ANY+=(-e "$pattern"); done

blob=$(mktemp)
unquoted=$(mktemp)
trap 'rm -f "$blob" "$unquoted"' EXIT

# One sed loop for each allowed value. It blanks the quote or equals sign in
# front of the value, so LONG_VALUE no longer sees one start there. The rest of
# the line stays, so another value on it is still checked, and a longer value that
# contains an allowed one is no match.
ALLOW=()
opener='["'\''`=]'
end='([^A-Za-z0-9_-]|$)'

# The staged list, like the staged files: an edit that isn't in the commit lets
# nothing through.
if git show ":$ALLOWED_FILE" >"$blob" 2>/dev/null; then
  number=0
  while IFS= read -r line || [ -n "$line" ]; do
    number=$((number + 1))
    IFS=$' \t\r' read -r value extra <<<"${line%%#*}" || true
    [ -n "$value" ] || continue
    # Nothing in such a value means anything to sed.
    if [ -n "$extra" ] || ! [[ $value =~ ^[A-Za-z0-9_-]{40,}$ ]]; then
      echo "NOT ONE EXACT VALUE: $ALLOWED_FILE line $number"
      echo "A line is 40 or more letters, digits, _ or -, then an optional # comment."
      exit 1
    fi
    ALLOW+=(-e ":v$number" -e "s/$opener$value$end/ $value\\1/" -e "tv$number")
  done <"$blob"
fi

# report <file> <pattern> <scanned text>: name the lines that match, if any.
report() {
  local lines
  # No `head` in this pipeline: under pipefail, head closing early SIGPIPEs
  # grep, the pipeline "fails", and a file with many hits would read as clean.
  lines=$(grep -nIE -e "$2" "$3" | cut -d: -f1 | paste -sd, - || true)
  if [ -n "$lines" ]; then
    # Line numbers only: echoing the match would put the secret in terminal
    # scrollback and CI logs.
    echo "SECRET DETECTED in $1 (pattern: $2) at line(s): $lines"
    FOUND=1
    if [ "$2" = "$LONG_VALUE" ]; then FOUND_LONG=1; fi
  fi
}

for file in "$@"; do
  # Env files are blocked by name, whatever they contain. Templates are fine.
  case "$(basename "$file")" in
    .env.example | .env.sample | .env.template | .env.*.example) ;;
    .env | .env.*)
      echo "ENV FILE STAGED: $file (add it to .gitignore; commit a .env.example instead)"
      FOUND=1
      continue
      ;;
  esac

  # Lockfiles are integrity hashes all the way down.
  case "$file" in
    *.lock | *-lock.json | *-lock.yaml | *.lockb) continue ;;
  esac

  # Deleted or not in the index: nothing to scan.
  git show ":$file" >"$blob" 2>/dev/null || continue

  # Fast path: one pass for all patterns. -I skips binary blobs; -e because
  # one pattern starts with dashes.
  grep -qIE "${ANY[@]}" "$blob" || continue

  for pattern in "${PATTERNS[@]}"; do report "$file" "$pattern" "$blob"; done

  if [ "${#ALLOW[@]}" -eq 0 ]; then
    report "$file" "$LONG_VALUE" "$blob"
  else
    # Not in a pipeline: if sed fails, the script stops, instead of finding
    # nothing. In the C locale sed takes any bytes.
    LC_ALL=C sed -E "${ALLOW[@]}" "$blob" >"$unquoted"
    report "$file" "$LONG_VALUE" "$unquoted"
  fi
done

if [ "$FOUND" -eq 1 ]; then
  echo ""
  echo "Commit blocked: potential secrets in staged files."
  echo "Rotate any real key that was staged, even if you never commit it."
  echo "False positive? LEFTHOOK_EXCLUDE=secrets git commit ..."
  if [ "$FOUND_LONG" -eq 1 ]; then
    echo "A long value that is no secret, such as a commit hash, can be listed in"
    echo "$ALLOWED_FILE. The pull request then needs a person's /allow."
  fi
  exit 1
fi
