#!/usr/bin/env bash
# Block commits that stage credentials.
#
#   check-secrets.sh FILE...     paths from the repo root
#
# Gitleaks does the search, with its own rules and those in .gitleaks.toml.
# It gets copies of the STAGED blobs, not the working-tree files: what gets
# committed is the index, and a key that was staged and then deleted from the
# working copy is still in the commit.
#
# Runs on every staged file (no glob in lefthook.yml), so a key pasted into a
# .md, .env or .txt is caught too. CI runs it over `git ls-files`.
#
# False positive? Add an exception to .gitleaks.toml, by its rule, file and exact
# value: CI has to pass as well.
#
# Without a complete scan it never passes: exit 1 is a finding, exit 2 says why
# there was no scan.
#
# Known limits, all Gitleaks' own: it skips binary files and some names (images,
# fonts, node_modules, go.sum, jquery.js, .gitleaks.toml and more, the first
# list in its config/gitleaks.toml); it passes a value that contains "false" or
# the whole alphabet; and it reads a file over 100 KB in pieces, so it can miss
# a value on the border of two when there is no blank line near it.
set -euo pipefail

# To update: the new version, and its sums from gitleaks_<version>_checksums.txt
# on https://github.com/gitleaks/gitleaks/releases.
VERSION=8.30.1

fail() {
  echo "SECRETS SCAN FAILED: $1" >&2
  exit 2
}

[ "$#" -gt 0 ] || exit 0

archive=tar.gz
program=gitleaks
system=$(uname -s)
# Git Bash and its relatives, which run the Windows build.
case "$system" in
  MINGW* | MSYS* | CYGWIN*) system=Windows archive=zip program=gitleaks.exe ;;
esac

case "$system/$(uname -m)" in
  Linux/x86_64) platform=linux_x64 sum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
  Linux/aarch64 | Linux/arm64) platform=linux_arm64 sum=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;;
  Darwin/x86_64) platform=darwin_x64 sum=dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709 ;;
  Darwin/arm64) platform=darwin_arm64 sum=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
  Windows/x86_64) platform=windows_x64 sum=d29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e ;;
  Windows/aarch64 | Windows/arm64) platform=windows_arm64 sum=b95f5e4f5c425cedca7ee203d9afd29597e692c4924a12ed42f970537c72cc0f ;;
  *) fail "no Gitleaks download is pinned for $(uname -s) $(uname -m)" ;;
esac

config="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/.gitleaks.toml"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/gitleaks/$VERSION/$platform"
gitleaks="$cache/$program"

work=""
part=""
trap 'rm -rf "$work" "$part"' EXIT

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1
}

unpack() {
  case "$archive" in
    zip) unzip -q "$1" "$program" LICENSE -d "$part" ;;
    *) tar -xzf "$1" -C "$part" "$program" LICENSE ;;
  esac
}

# Each run downloads into a folder of its own, and the checked file moves into
# place in one step: a second commit at the same moment never sees half a file.
download() {
  local name="gitleaks_${VERSION}_$platform.$archive" got
  mkdir -p "$cache" 2>/dev/null || fail "can't write to $cache"
  part=$(mktemp -d "$cache/part.XXXXXX" 2>/dev/null) || fail "can't write to $cache"
  curl -fsSL --retry 2 --connect-timeout 10 --max-time 120 -o "$part/$name" \
    "https://github.com/gitleaks/gitleaks/releases/download/v$VERSION/$name" 2>/dev/null ||
    fail "Gitleaks $VERSION isn't on this machine and couldn't be downloaded from GitHub"
  got=$(sha256 "$part/$name") || fail "couldn't take the checksum of $name"
  [ "$got" = "$sum" ] || fail "$name has the wrong checksum, so it wasn't used (expected $sum, got $got)"
  unpack "$part/$name" >/dev/null 2>&1 || fail "couldn't unpack $name"
  # The licence first: where the program is, its licence is too.
  { mv -f "$part/LICENSE" "$cache/LICENSE" && mv -f "$part/$program" "$gitleaks"; } 2>/dev/null ||
    fail "can't write to $cache"
}

top=$(git rev-parse --show-toplevel 2>/dev/null) || fail "this isn't a Git repo"
cd "$top"
work=$(mktemp -d) || fail "couldn't make a temporary folder"

found=0
copies=0
for file in "$@"; do
  # Env files are blocked by name, whatever they contain. Templates are fine.
  case "${file##*/}" in
    .env.example | .env.sample | .env.template | .env.*.example) ;;
    .env | .env.*)
      echo "ENV FILE STAGED: $file (add it to .gitignore; commit a .env.example instead)"
      found=1
      continue
      ;;
  esac

  # Lockfiles are integrity hashes all the way down.
  case "$file" in
    *.lock | *-lock.json | *-lock.yaml | *.lockb) continue ;;
  esac

  # Deleted, not in the index, or a submodule: nothing to scan. This asks the
  # index only, so a blob that is missing or damaged fails below.
  entry=$(git --literal-pathspecs ls-files -s -- "$file" 2>/dev/null) || fail "couldn't read the index for $file"
  case "$entry" in "" | 160000\ *) continue ;; esac

  # A numbered folder for each copy, so that none can overwrite another.
  # Gitleaks skips .svg by name, as an image, but it is text like any other.
  copies=$((copies + 1))
  case "$file" in
    *.[sS][vV][gG]) copy="$work/svg/$copies/$file.txt" ;;
    *) copy="$work/staged/$copies/$file" ;;
  esac
  { mkdir -p "${copy%/*}" && git show ":0:$file" >"$copy" 2>/dev/null; } || fail "couldn't read the staged $file"
done

if [ "$copies" -gt 0 ]; then
  [ -x "$gitleaks" ] || download

  # File, line and rule only: the value would end up in terminal scrollback and
  # CI logs.
  echo '{{range .}}{{.File}}:{{.StartLine}} ({{.RuleID}}){{"\n"}}{{end}}' >"$work/line.tmpl"

  # Run from the parent of the copies, so that a .gitleaksignore among them is
  # only a file to scan. Exit 1 is what Gitleaks also uses for its own errors,
  # so findings get a number of their own. The outer braces keep back the line
  # that bash itself prints about a program that was killed.
  status=0
  { (cd "$work" && "$gitleaks" dir . --config "$config" --no-banner --no-color --redact \
    --ignore-gitleaks-allow --log-level error --exit-code 10 \
    --report-format template --report-template line.tmpl --report-path report) \
    >"$work/log" 2>&1 || status=$?; } 2>/dev/null

  # It can log an error about one file and still end with 0.
  if [ "$status" -ne 10 ] && { [ "$status" -ne 0 ] || [ -s "$work/log" ]; }; then
    # Its last line, without the colours and the time.
    reason=$(tail -n 1 "$work/log" | sed -E -e $'s/\033\\[[0-9;]*m//g' -e 's/^[0-9:]+[AP]M //')
    fail "Gitleaks ended with exit $status: ${reason:-it gave no reason}"
  fi

  # It writes a report after a clean scan too. An empty file in its place, which
  # a damaged cache can leave, runs as an empty script: exit 0 and no scan.
  [ -f "$work/report" ] || fail "Gitleaks left no report, so there was no scan; delete $cache and try again"

  if [ "$status" -eq 10 ]; then
    found=1
    sed -nE -e 's/^(svg.*)\.txt(:[0-9]+ \([^()]*\))$/\1\2/' \
      -e 's,^(staged|svg)/[0-9]+/,SECRET DETECTED in ,p' "$work/report" | sort -u
  fi
fi

if [ "$found" -eq 1 ]; then
  echo ""
  echo "Blocked: potential secrets in the files above."
  echo "Rotate any real key that was staged, even if you never commit it."
  echo "False positive? Add an exception to .gitleaks.toml, by its rule, file and exact value."
  exit 1
fi
