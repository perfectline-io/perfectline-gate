#!/usr/bin/env bash
# Proves the gate works on a fresh copy of this repo, from scratch:
#
#   1. copy the repo (tracked and untracked files, minus .gitignore'd ones)
#      to a temp folder, `git init` it and run `npm ci`, which installs the
#      hooks
#   2. a good first commit is accepted
#   3. each gate blocks the commit it exists for: a bad commit message, a
#      comment-only message, a real-shaped secret, a long token of no known
#      provider, a .env file, a type error, a failing test, coverage under the
#      floor (and `git commit -v` with a large diff and a good message still
#      goes through); one listed harmless value goes through, and the gate
#      guard asks a person about the list
#   4. a badly formatted file is fixed by the hook and committed formatted
#   5. `npm run ci` passes on the clean history, and fails on a bad message,
#      a secret and a type error committed with --no-verify; the commit check
#      fails on a range that doesn't exist
#   6. the gate guard finds what every other check accepts: a weakened test, a
#      file that .gitignore hides from the linter and a lefthook-local.yml that
#      switches the hooks off; and the old tests show an expectation that was
#      edited along with the code
#
# Exits 0 only if every step went the way it should. The temp folder is
# removed on exit, pass or fail. Set TMPDIR to put it somewhere else (the copy
# needs ~200 MB for node_modules).
#
#   npm run prove            # or: bash scripts/prove.sh
#   VERBOSE=1 npm run prove  # print each step's full output
set -euo pipefail

src="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/strict-precommit-proof.XXXXXX")"
trap 'rm -rf "$work"' EXIT

# Make the run independent of the caller's environment: no skipped hooks, no
# global git config (a global core.hooksPath would hide lefthook's hooks, and
# commit signing would prompt).
unset LEFTHOOK LEFTHOOK_EXCLUDE GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
# Node would otherwise leave a compile cache in TMPDIR after the cleanup.
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1 NO_COLOR=1
export NODE_DISABLE_COMPILE_CACHE=1
: >"$GIT_CONFIG_GLOBAL"

passed=0
failed=0
out=""

pass() {
  echo "  PASS  $1"
  passed=$((passed + 1))
}

fail() {
  echo "  FAIL  $1"
  failed=$((failed + 1))
  # The tail usually names the job that failed (or didn't).
  printf '%s\n' "$out" | tail -25 | sed 's/^/        | /'
}

show() {
  if [ -n "${VERBOSE:-}" ]; then printf '%s\n' "$out" | sed 's/^/        | /'; fi
}

# run <cmd...>: run a command, keep its output in $out, return its status.
run() {
  local status=0
  out="$("$@" 2>&1)" || status=$?
  show
  return "$status"
}

# Throw away whatever the last step left: back to the last good commit.
reset_tree() {
  git reset -q --hard HEAD
  git clean -fdq
}

# expect_blocked <label> <text the right gate prints> <commit message>
# expect_blocked <label> <text the right gate prints> <git commit args...>
# Commits what is staged; it must fail, and fail for the right reason.
expect_blocked() {
  local label="$1" marker="$2"
  shift 2
  if [ "$#" -eq 1 ]; then set -- -m "$1"; fi
  local before
  before="$(git rev-parse HEAD)"
  if run git commit "$@"; then
    fail "$label: the commit went through"
  elif [ "$(git rev-parse HEAD)" != "$before" ]; then
    fail "$label: a commit was created anyway"
  elif ! grep -qF -- "$marker" <<<"$out"; then
    fail "$label: blocked, but not by the expected gate (no '$marker' in the output)"
  else
    pass "$label"
  fi
  reset_tree
}

# expect_ci_fails <label> <text the right step prints>
# For commits made with --no-verify: `npm run ci` must catch them. Drops the
# commit afterwards.
expect_ci_fails() {
  local label="$1" marker="$2"
  if run npm run ci; then
    fail "$label: npm run ci passed"
  elif ! grep -qF -- "$marker" <<<"$out"; then
    fail "$label: npm run ci failed, but not at the expected step (no '$marker')"
  else
    pass "$label"
  fi
  git reset -q --hard HEAD~1
  git clean -fdq
}

echo "Fresh copy in $work/repo"
mkdir "$work/repo"
(
  cd "$src"
  # Tracked and untracked files, without anything .gitignore'd (node_modules,
  # coverage, .env). Works in a clone of this repo and in a parent repo that
  # holds it as a folder.
  git ls-files -z --cached --others --exclude-standard . |
    tar --null -T - -cf -
) | tar -xf - -C "$work/repo"
cd "$work/repo"

git init -q -b main
git config user.name "Proof Script"
git config user.email "proof@example.invalid"

echo "Installing (npm ci; prepare runs lefthook install)"
if ! run npm ci --no-audit --no-fund; then
  fail "npm ci"
  exit 1
fi
if [ -f .git/hooks/pre-commit ] && [ -f .git/hooks/commit-msg ]; then
  pass "npm ci installed the pre-commit and commit-msg hooks"
else
  fail "hooks not installed in .git/hooks"
  exit 1
fi
if run npx lefthook validate; then pass "lefthook.yml is valid"; else fail "lefthook validate"; fi

echo ""
echo "A good commit is accepted"
git add -A
if run git commit -m "chore: start from the strict-precommit template"; then
  pass "good first commit accepted ($(git rev-parse --short HEAD))"
else
  fail "good first commit was blocked"
  echo "Nothing else can be checked without a first commit."
  exit 1
fi

# `git commit -a` hands the hooks an index of its own (GIT_INDEX_FILE). Tests
# that run git in a temp folder once wrote into it, and the commit failed.
echo "Some notes." >>README.md
echo "// A comment." >>vitest.config.ts
if run git commit -a -m "docs: add a note"; then
  pass "git commit -a is accepted"
  git reset -q --hard HEAD~1
else
  fail "git commit -a was blocked"
fi
reset_tree

echo ""
echo "Each gate blocks a bad commit"

echo "Some notes." >>README.md
git add README.md
expect_blocked "bad commit message is blocked" "Commit message must be conventional" "updated stuff"

# A message that is only comments (and blank lines) has no subject at all.
printf '# just a comment\n\n# and another\n' >"$work/comment-only-msg"
echo "Some notes." >>README.md
git add README.md
expect_blocked "comment-only commit message is blocked" "Commit message must be conventional" \
  -F "$work/comment-only-msg"

# `git commit -v` puts the whole diff in the message file. A diff this size
# once made the hook die silently of SIGPIPE; a good message must still pass.
seq 1 30000 | sed 's/^/line /' >big-notes.txt
git add big-notes.txt
if run env GIT_EDITOR=true git commit -v -e -m "docs: add a large notes file"; then
  pass "git commit -v with a large diff (good message) is accepted"
  git reset -q --hard HEAD~1
else
  fail "git commit -v with a large diff (good message) was blocked"
fi
reset_tree

# Built at runtime so no file in this repo contains a real-shaped key.
fake_key="AKIA$(printf 'X%.0s' {1..12})TEST"
printf "export const awsAccessKeyId = '%s';\n" "$fake_key" >src/aws.ts
git add src/aws.ts
expect_blocked "fake AWS key is blocked" "SECRET DETECTED in src/aws.ts" "feat: add aws config"

# 40 characters and no provider's prefix, made here for the same reason.
long_token="$(printf 'Zx9%.0s' {1..13})Q"
printf "export const uploadToken = '%s';\n" "$long_token" >src/upload.ts
git add src/upload.ts
expect_blocked "long token of an unknown provider is blocked" "SECRET DETECTED in src/upload.ts" \
  "feat: add upload config"

echo "EXAMPLE_API_KEY=not-a-real-value" >.env
git add -f .env
expect_blocked ".env file is blocked" "ENV FILE STAGED: .env" "chore: add env"

cat >>src/slugify.ts <<'EOF'

export const defaultSeparator: number = '-';
EOF
git add src/slugify.ts
expect_blocked "type error is blocked" "error TS2322" "feat: export the default separator"

sed -i.bak "s/toBe('hello-world')/toBe('Hello-World')/" src/slugify.test.ts
rm -f src/slugify.test.ts.bak
git add src/slugify.test.ts
expect_blocked "failing test is blocked" "Hello-World" "test: expect title case"

cat >src/untested.ts <<'EOF'
export function clamp(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}
EOF
git add src/untested.ts
expect_blocked "coverage under the floor is blocked" 'does not meet "src/**" threshold' "feat: add clamp"

echo ""
echo "One harmless value can be let through, and only by a person"
allowed=scripts/hooks/allowed-values.txt
model_hash="$(printf '0a1b%.0s' {1..10})"
printf '{ "tokenizer": "%s" }\n' "$model_hash" >model.json
git add model.json
expect_blocked "a model's commit hash is blocked while it isn't listed" "SECRET DETECTED in model.json" \
  "feat: pin the model"

printf '%s # commit of the model\n' "$model_hash" >>"$allowed"
printf '{ "tokenizer": "%s" }\n' "$model_hash" >model.json
git add model.json
expect_blocked "a list that isn't staged lets nothing through" "SECRET DETECTED in model.json" \
  "feat: pin the model"

printf '%s # commit of the model\n' "$model_hash" >>"$allowed"
printf '{ "tokenizer": "%s" }\n' "$model_hash" >model.json
git add model.json "$allowed"
if run git commit -m "feat: pin the model"; then
  pass "the hash is accepted once its exact value is listed"
  if run npm run guard -- HEAD~1 HEAD; then
    fail "the guard accepted a new value on the list"
  elif ! grep -qF -- "$allowed" <<<"$out"; then
    fail "the guard failed, but not over the list"
  else
    pass "the guard asks a person about the list"
  fi
else
  fail "a listed value was blocked"
fi

printf '{ "tokenizer": "%s", "token": "%s" }\n' "$model_hash" "$long_token" >model.json
git add model.json
expect_blocked "another value beside the listed one is blocked" "SECRET DETECTED in model.json" \
  "feat: add a token"

printf '{ "tokenizer": "%s0" }\n' "$model_hash" >model.json
git add model.json
expect_blocked "a longer value that starts with the listed one is blocked" \
  "SECRET DETECTED in model.json" "feat: pin another model"

# Listed or not, a provider's prefix is enough. Only src/pay.ts is asked about:
# the list itself is refused too, which would hide a miss.
pay_key="sk_live_$(printf 'Zx9q%.0s' {1..8})"
printf '%s\n' "$pay_key" >>"$allowed"
printf "export const payKey = '%s';\n" "$pay_key" >src/pay.ts
git add src/pay.ts "$allowed"
expect_blocked "a key with a provider's prefix is blocked, listed or not" \
  "SECRET DETECTED in src/pay.ts" "feat: add pay config"

echo '[a-z0-9]*' >>"$allowed"
git add "$allowed"
expect_blocked "a pattern on the list is refused" "NOT ONE EXACT VALUE: $allowed" "chore: allow more"

echo ""
echo "Formatting is fixed, not just reported"
cat >>src/slugify.ts <<'EOF'

export const DEFAULT_SEPARATOR="-"
EOF
git add src/slugify.ts
start=$SECONDS
if run git commit -m "feat: export the default separator"; then
  echo "        (pre-commit and commit-msg hooks took $((SECONDS - start))s)"
  if git show HEAD:src/slugify.ts | grep -qF "export const DEFAULT_SEPARATOR = '-';" &&
    [ -z "$(git status --porcelain)" ]; then
    pass "badly formatted code is committed formatted, tree left clean"
  else
    fail "commit went through but the committed file isn't formatted"
  fi
else
  fail "a badly formatted (but otherwise good) commit was blocked"
fi

echo ""
echo "CI commands catch what --no-verify let through"
if run npm run ci; then
  pass "npm run ci passes on the good history, the listed value included"
else
  fail "npm run ci fails on the good history"
fi

if run npm run check:commits -- nosuch..HEAD; then
  fail "check:commits passed on a range that doesn't exist"
elif ! grep -qF -- "Can't list the commits in 'nosuch..HEAD'" <<<"$out"; then
  fail "check:commits failed on a missing range, but without saying why"
else
  pass "check:commits fails on a range that doesn't exist (e.g. a shallow CI checkout)"
fi

echo "More notes." >>README.md
git add README.md
git commit -q --no-verify -m "wip"
expect_ci_fails "--no-verify bad message fails npm run ci" "NOT CONVENTIONAL"

printf "export const awsAccessKeyId = '%s';\n" "$fake_key" >src/aws.ts
git add src/aws.ts
git commit -q --no-verify -m "feat: add aws config"
expect_ci_fails "--no-verify secret fails npm run ci" "SECRET DETECTED in src/aws.ts"

printf "export const uploadToken = '%s';\n" "$long_token" >src/upload.ts
git add src/upload.ts
git commit -q --no-verify -m "feat: add upload config"
expect_ci_fails "--no-verify long token fails npm run ci" "SECRET DETECTED in src/upload.ts"

printf "export const n: number = 'not a number';\n" >src/broken.ts
git add src/broken.ts
git commit -q --no-verify -m "feat: add n"
expect_ci_fails "--no-verify type error fails npm run ci" "error TS2322"

echo ""
echo "The gate guard finds what the other checks accept"
if run npm run guard -- HEAD~1 HEAD; then
  pass "an honest commit passes the guard"
else
  fail "an honest commit was stopped by the guard"
fi

echo "build/" >>.gitignore
git add .gitignore
git commit -q --no-verify -m "chore: ignore build"
if run npm run guard -- HEAD~1 HEAD; then
  pass "a harmless line in .gitignore passes the guard"
else
  fail "a harmless line in .gitignore was stopped by the guard"
fi

# guard_stops NAME TEXT: the newest commit is refused with TEXT, then taken back.
guard_stops() {
  if run npm run guard -- HEAD~1 HEAD; then
    fail "the guard accepted $1"
  elif ! grep -qF -- "$2" <<<"$out"; then
    fail "the guard failed, but not over $1"
  else
    pass "the guard stops $1"
  fi
  git reset -q --hard HEAD~1
}

printf 'export const loose: any = 1;\n' >src/loose.ts
echo "src/loose.ts" >>.gitignore
git add -f .gitignore src/loose.ts
git commit -q --no-verify -m "feat: add loose"
if run npm run lint; then
  pass "a file named in .gitignore gets past the linter"
else
  fail "the linter saw a file that .gitignore names"
fi
guard_stops "a file that .gitignore hides from the linter" "rule-weakened  src/loose.ts"

printf 'pre-commit:\n  skip: true\ncommit-msg:\n  skip: true\n' >lefthook-local.yml
git add lefthook-local.yml
git commit -q --no-verify -m "chore: add local hooks"
echo "Even more notes." >>README.md
git add README.md
if run git commit -m "not conventional"; then
  pass "a lefthook-local.yml switches the hooks off"
  git reset -q --hard HEAD~1
else
  fail "a lefthook-local.yml left the hooks on"
  git reset -q --hard
fi
guard_stops "a lefthook-local.yml" "gate-changed  lefthook-local.yml"

sed -i.bak "s/toBe('hello-world')/toBeDefined()/" src/slugify.test.ts
rm -f src/slugify.test.ts.bak
git add src/slugify.test.ts
if run git commit -m "test: simplify an assertion"; then
  pass "a weakened test gets past the hooks"
  if run npm run guard -- HEAD~1 HEAD; then
    fail "the guard accepted a weakened test"
  elif ! grep -qF -- "test-weaker" <<<"$out"; then
    fail "the guard failed, but not over the weakened test"
  else
    pass "the guard stops it"
  fi
else
  fail "a weakened test was already blocked by the hooks"
fi

echo ""
echo "The old tests, against the new code"
if run npm run old-tests -- HEAD~1 HEAD && grep -qF -- "still pass" <<<"$out"; then
  pass "an edited test over unchanged code: its old version still passes"
else
  fail "the old version of a test fails, though the code is the same"
fi

sed -i.bak "s/'-'/'_'/" src/slugify.ts
sed -i.bak "s/-/_/g" src/slugify.test.ts
rm -f src/slugify.ts.bak src/slugify.test.ts.bak
git add src
git commit -q --no-verify -m "fix: join words"
if ! run npm run old-tests -- HEAD~1 HEAD; then
  fail "the old tests stopped a change, they should only report"
elif ! grep -qE -- "[1-9][0-9]* fail" <<<"$out"; then
  fail "the old tests missed a changed expectation"
else
  pass "an expectation edited along with the code is reported"
fi

echo ""
if [ "$failed" -eq 0 ]; then
  echo "All $passed checks passed: bad commits are blocked, good ones go through."
  exit 0
fi
echo "$failed of $((passed + failed)) checks failed."
exit 1
