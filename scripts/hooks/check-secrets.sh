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
set -euo pipefail

# Real-shaped tokens only: each pattern requires the provider's prefix and a
# realistic length, so placeholders like `sk_test_123` in docs and tests pass.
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

FOUND=0

ANY=()
for pattern in "${PATTERNS[@]}"; do ANY+=(-e "$pattern"); done

blob=$(mktemp)
trap 'rm -f "$blob"' EXIT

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

  for pattern in "${PATTERNS[@]}"; do
    # No `head` in this pipeline: under pipefail, head closing early SIGPIPEs
    # grep, the pipeline "fails", and a file with many hits would read as clean.
    lines=$(grep -nIE -e "$pattern" "$blob" | cut -d: -f1 | paste -sd, - || true)
    if [ -n "$lines" ]; then
      # Line numbers only: echoing the match would put the secret in terminal
      # scrollback and CI logs.
      echo "SECRET DETECTED in $file (pattern: $pattern) at line(s): $lines"
      FOUND=1
    fi
  done
done

if [ "$FOUND" -eq 1 ]; then
  echo ""
  echo "Commit blocked: potential secrets in staged files."
  echo "Rotate any real key that was staged, even if you never commit it."
  echo "False positive? LEFTHOOK_EXCLUDE=secrets git commit ..."
  exit 1
fi
