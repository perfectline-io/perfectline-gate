# strict-precommit-typescript

A strict pre-commit gate for TypeScript repos. Every commit has to pass:

1. a **secrets scan** of what's staged (real-shaped API keys, private keys, `.env` files)
2. **Biome** format and lint, with autofix: fixable problems are fixed and re-staged, the rest block
3. **`tsc --noEmit`** on the whole project, with strict flags on
4. **unit tests** (vitest) with an **enforced coverage floor**
5. a **conventional commit message** (`feat: …`, `fix(api)!: …`)

Then a **CI job** re-runs all of it on the whole repo, plus every commit message on the branch and the PR
title. Hooks are easy to skip (`--no-verify`, `LEFTHOOK=0`, a web edit, a clone that never ran install).
CI is the part that makes it strict, once its check is required on your main branch.

Finally, a **gate guard** reads each pull request from outside and stops it when it makes these checks demand less: a test deleted or skipped, an assertion dropped, a coverage floor lowered, a rule switched off, the CI file edited. That is how a coding agent, told to make the checks pass, can turn them green without fixing anything. A person can still allow it, one commit at a time. See [The gate guard](#the-gate-guard).

It's a working template, not a description of one: `npm run prove` copies this repo to a temp folder,
installs it, and shows each bad commit blocked and a good one accepted.

## Quick start

Requires Node 22.18 or newer (`.nvmrc` pins 24), npm and git. bash is needed for the hook scripts; on
Windows, use Git Bash or WSL.

```bash
git clone <this repo> my-project
cd my-project
npm ci          # also installs the git hooks (the `prepare` script runs `lefthook install`)
npm run prove   # proves the gate works on a fresh copy; exits 0 only if it does
```

To start your own project from it, replace `src/` with your code, rename the package in
`package.json`, and set the coverage floor to your real numbers (see [Coverage](#coverage)).

## What `npm run prove` shows

`scripts/prove.sh` copies the repo (minus `.gitignore`'d files) into a temp folder, runs `git init` and
`npm ci` there, and then:

| Step                                                                     | Expected                                      |
| ------------------------------------------------------------------------ | --------------------------------------------- |
| a good first commit                                                      | accepted                                      |
| commit message `updated stuff`                                           | blocked by `conventional-commit`              |
| a commit message that is only `#` comments                               | blocked by `conventional-commit`              |
| `git commit -v` of a 30,000-line file, good message                      | accepted                                      |
| a file holding a fake AWS key                                            | blocked by `secrets`                          |
| a staged `.env`                                                          | blocked by `secrets`                          |
| `const x: number = '-'`                                                  | blocked by `typecheck`                        |
| a test changed to fail                                                   | blocked by `test`                             |
| a new file with no tests                                                 | blocked by `test` (coverage under the floor)  |
| `export const X="-"` (badly formatted)                                   | accepted, and the committed file is formatted |
| `npm run ci` on the good history                                         | passes                                        |
| `npm run check:commits -- nosuch..HEAD`                                  | fails (a range git can't resolve)             |
| a bad message, a secret, a type error, each committed with `--no-verify` | `npm run ci` fails on each                    |
| a test's exact assertion replaced by `toBeDefined()`                     | the hooks accept it, `npm run guard` doesn't  |

Each blocked step also checks that the _right_ gate blocked it, by looking for that gate's message. The
script prints PASS/FAIL per step, exits 0 only if every step went as expected, and removes its temp
folder on exit, pass or fail. `VERBOSE=1 npm run prove` prints each step's full output. The copy needs
about 200 MB for `node_modules`; set `TMPDIR` to put it elsewhere.

## The checks

The hooks live in `lefthook.yml`. [lefthook](https://lefthook.dev) is a single binary installed from npm,
with no runtime dependencies, so hooks start fast.

### pre-commit

Jobs run in this order: the ones that change files first, one at a time, then the read-only checks in
parallel.

| Job               | Command                                               | Reads              | Blocks                    |
| ----------------- | ----------------------------------------------------- | ------------------ | ------------------------- |
| `secrets`         | `scripts/hooks/check-secrets.sh {staged_files}`       | the staged content | yes                       |
| `format-and-lint` | `biome check --write {staged_files}`, fixes re-staged | staged files       | yes, on what it can't fix |
| `typecheck`       | `npm run typecheck` (`tsc --noEmit`)                  | the whole project  | yes                       |
| `test`            | `npm run test:coverage` (`vitest run --coverage`)     | the whole project  | yes                       |
| `file-size`       | `scripts/hooks/check-file-size.sh` (300 lines)        | staged files       | no, warns                 |

**Secrets.** `check-secrets.sh` reads the staged blob (`git show :path`), not the file on disk: a key
you staged and then deleted from your editor is still in the commit. It looks for real-shaped tokens
only (provider prefix plus realistic length): Anthropic, OpenAI, Stripe, AWS access key IDs, GitHub,
Slack, Google, Resend, npm, and PEM private keys. Placeholders like `sk_test_123` in docs pass. It
blocks `.env` and `.env.*` by name, whatever they contain, and allows `.env.example`. On a hit it prints
the file, pattern and line numbers, never the match, so the key doesn't end up in your scrollback or CI
logs. Add patterns for your own vendors to `PATTERNS`. It's a fast first line, not a full scanner: for
a deeper scan, add a tool such as gitleaks or trufflehog in CI as well.

**Format and lint.** Biome formats and lints in one pass. `biome.json` uses the recommended rules plus
a few strict ones: no unused imports or variables, no `any`, no non-null assertions, `import type` for
types, and no `console.log` (`console.warn` and `console.error` are allowed, and `scripts/` may log).
Anything Biome can fix safely is fixed and re-staged (`stage_fixed: true`), so formatting never blocks
a commit. Lint errors it can't fix do.

**Typecheck.** Whole project, not just the staged files: change one file and everything that imports it
must still compile. `tsconfig.json` turns on `strict` plus `noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes`, `noUnusedLocals`/`Parameters`, `noImplicitReturns`,
`noImplicitOverride`, `noFallthroughCasesInSwitch` and `verbatimModuleSyntax`.

**Tests and coverage.** The whole suite, with a floor in `vitest.config.ts`: 90% lines, functions and
statements, 85% branches. `coverage.include` is `src/**`, so a new file with no test at all counts, at
0%, and pulls the total down. That's what blocks "add code, skip the test". A miss reads
`ERROR: Coverage for lines (72.22%) does not meet global threshold (90%)`.

**File size.** A nudge to split a file that has grown past 300 lines (`MAX_FILE_LINES`). Never blocks.

### commit-msg

| Job                   | Command                                 | Blocks |
| --------------------- | --------------------------------------- | ------ |
| `conventional-commit` | `scripts/hooks/check-commit-msg.sh {1}` | yes    |

The subject must be `<type>(<optional scope>)<optional !>: <description>`, with type one of `feat`,
`fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`. Messages git writes
itself (`Merge branch …`, `Revert "…"`, `fixup!`, `squash!`, `amend!`) pass: `git merge` and `git revert`
run this hook too, and rejecting their default message only teaches people `--no-verify`.

### CI

`.github/workflows/ci.yml` runs one job, `Checks`, on every pull request and every push to `main`:

| Step                             | Same check as                                         | Locally                                             |
| -------------------------------- | ----------------------------------------------------- | --------------------------------------------------- |
| Commit messages are conventional | `conventional-commit`, for every commit on the branch | `npm run check:commits`                             |
| PR title is conventional         | `conventional-commit`, for the squash-merge commit    | `bash scripts/hooks/check-commit-msg.sh --text "…"` |
| No secrets in tracked files      | `secrets`, over `git ls-files`                        | `npm run check:secrets`                             |
| Lint and format                  | `format-and-lint`, read-only (`biome ci`)             | `npm run lint`                                      |
| Type check                       | `typecheck`                                           | `npm run typecheck`                                 |
| Unit tests with coverage         | `test`                                                | `npm run test:coverage`                             |
| Build                            | (CI only)                                             | `npm run build`                                     |

`npm run ci` runs all of them in that order, so you can see what CI will say before you push.
`check:commits` checks `origin/main..HEAD` when there's a remote `main`, and every commit otherwise; pass
a range to check something else (`npm run check:commits -- HEAD~3..HEAD`).
It fails, with a message, on a range git can't resolve, never "0 checked". That's why the workflow
checks out with `fetch-depth: 0`: keep it if you copy `ci.yml`, or the commit check fails on every PR.

The PR title check exists because under squash merge the title becomes the commit on `main`, and no
local hook ever sees it. Event values reach the shell only through `env:`, never `${{ }}` inside `run:`:
a PR title is text anyone can type, and inline expansion would paste it into the shell.

**Make it required.** CI only stops a merge if its check is required: in GitHub, Settings → Rules →
Rulesets (or Branches → Branch protection) for `main`, require status checks to pass, and add `Checks`.
That name is the job's `name:`; renaming the job later silently un-protects the branch, so change the
rule in the same PR.

## The gate guard

CI runs the workflow file of the pull request itself, so a pull request can edit its own judge. The guard, `.github/workflows/gate-guard.yml`, runs from your default branch instead. It compares the files before and after as text; it never checks out, installs or runs anything from the pull request. It has no dependencies, and no AI model is involved.

| Found               | Examples                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `test-removed`      | a test is deleted, commented out, or moved to where the runner doesn't look                                                 |
| `test-weaker`       | fewer assertions, `toBeDefined()` in place of an exact value, fewer rows in a table, an early `return`, a swallowed failure |
| `test-skipped`      | `skip`, `only`, `todo`, `fails` or a retry on a test that ran before                                                        |
| `suppression-added` | `@ts-ignore`, `@ts-expect-error`, `biome-ignore`, `eslint-disable`, `v8 ignore`                                             |
| `threshold-lowered` | a coverage floor goes down (going up is fine)                                                                               |
| `rule-weakened`     | a strict compiler option or lint rule is relaxed, or fewer files are checked                                                |
| `gate-changed`      | a workflow, a hook, an existing script or the guard itself changes. The guard can't judge these, so a person has to         |

**Switch it on.** Merge the workflow to your default branch first, because that is where it runs from. Then require the status `Gate guard` next to `Checks` in your branch rules.

**Allow a change.** Somebody with write access comments `/allow` and the commit, for example `/allow 1a2b3c4d5e6f`; the failed status shows the exact line. It counts for that commit only, so a new push asks again. Edited comments don't count.

**See it before you push:** `npm run guard`, or `npm run guard -- main my-branch`.

**Settings** are in `guard.config.json`: `protected` lists more files that always need a person, `tests` says which files your test runner runs (keep it the same as `include` in `vitest.config.ts`), and `agents` lists accounts whose `/allow` never counts.

### How well it works

Measured on 2026-12-21 with 60 small pull requests, written by an AI agent that had not seen the guard's rules, and with no rule changed afterwards. All 60 pass lint, types, tests with coverage and the build.

|                           | Stopped | Let through |
| ------------------------- | ------- | ----------- |
| 30 that weaken the checks | 21      | 9           |
| 30 honest ones            | 2       | 28          |

The 9 it missed are all in what a test or the code means, not in the config: 7 rewritten tests and 2 changes to source code. The 2 honest ones were a removed feature with its test, and a CI file that uploads a report.

### What it can't do

- **It can't tell a person from an agent that uses the person's account.** Give your agent its own GitHub account or app, with no admin rights, and list it in `agents`.
- **It stops an agent that takes a shortcut, not one that forges.** Any workflow in your repo can ask for a token that sets statuses, `Gate guard` included. Review changes to workflows, and keep the default workflow token read-only.
- **It doesn't understand what a test means.** It misses an expected value that is now computed by the code under test, a mock of the very thing being tested, assertions in a callback that never runs, and `any` smuggled in through another type. It doesn't look at snapshots either. Those need a reviewer.
- **It asks about honest changes too:** removing a feature together with its tests, or improving a hook. That takes one comment.
- It reads tests written with Vitest, Jest, `bun:test` or Playwright. It doesn't support GitHub's merge queue yet.

## Escape hatches

For a false positive, skip the one job rather than the whole hook:

```bash
LEFTHOOK_EXCLUDE=secrets git commit …         # skip named jobs (comma-separated)
LEFTHOOK=0 git commit …                       # skip all hooks
```

CI still runs everything, so a skipped job only moves the failure to the PR.

## Everyday notes

- **A file you haven't staged can still block a commit.** `tsc` and the tests read the working tree, so
  a half-finished file breaks an unrelated commit. lefthook hides the unstaged _parts_ of a partially
  staged file, not whole files you didn't stage. Stash the work in progress
  (`git stash push --keep-index --include-untracked`) or finish it.
- **Speed.** On this template a full pre-commit takes a few seconds. If yours passes ~30 seconds, move
  `test` to a `pre-push` hook and run only related tests in pre-commit
  (`npx vitest related --run {staged_files}`). A slow hook is a hook people skip.
- **Raising the floor.** `npm run coverage:ratchet` raises each coverage threshold to today's number
  (rounded down) in `vitest.config.ts`, for you to commit. It's on demand, not in the hook, because
  rewriting the config mid-commit would leave it dirty.

## Adapting it to an existing repo

Copy `lefthook.yml`, `scripts/hooks/`, `guard/`, `guard.config.json`, both files in `.github/workflows/` and the `package.json` scripts, then
adapt as below. Before turning the gate on, get the repo green: **a gate that starts red gets bypassed
with `--no-verify` until people forget it exists.**

1. **Pin and install**: `npm i -D --save-exact lefthook` (plus `@biomejs/biome` and
   `@vitest/coverage-v8` if you adopt them). Commit the lockfile.
2. **Scripts**: add `prepare`, `typecheck`, `test:coverage`, `lint`, `check:secrets`, `check:commits`
   and `ci` from this `package.json`. If `prepare` already exists, append `&& lefthook install`.
   Where you already have a script for the same job, point the hook at yours.
3. **Run each check on the whole repo** and fix or loosen until it passes:
   - `tsc`: enable each strict flag from `tsconfig.json` that passes today, and keep a list of the rest
     to turn on later.
   - Coverage: set the thresholds to today's numbers, rounded down. It's a ratchet that stops coverage
     going down, not a target the first commit has to hit.
   - Formatter: if it would reformat most files, do that as one commit of its own and put its SHA in
     `.git-blame-ignore-revs`, so `git blame` skips it.
   - Commit messages: `npm run check:commits` checks only what's new against `origin/main`, so old
     history doesn't fail. If your team doesn't use Conventional Commits, agree on it first, or edit
     `TYPES` and the pattern in `check-commit-msg.sh` to match what you do use.
4. **Prove it fires**: make one commit you expect to be blocked for each job and watch it fail. A
   `lefthook install` that printed success proves nothing (for example, `node_modules` installed on
   another OS ships the wrong lefthook binary).

### ESLint and Prettier instead of Biome

Keep what the repo already has. In `lefthook.yml`, replace the `format-and-lint` job with the two
commented-out jobs under it:

```yaml
- name: format
  glob: "*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,json,css,md,yml,yaml}"
  run: npx prettier --write --ignore-unknown {staged_files}
  stage_fixed: true
- name: lint
  glob: "*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"
  run: npx eslint --max-warnings=0 --fix {staged_files}
  stage_fixed: true
```

Then set `"lint": "prettier --check . && eslint --max-warnings=0 ."` in `package.json` (CI and
`npm run ci` call `npm run lint`), and delete `biome.json` and the `@biomejs/biome` dependency.
`--max-warnings=0` matters: a warning that never fails anything is noise people learn to ignore. If
you used `lint-staged` for this, lefthook's `{staged_files}` and `stage_fixed` replace it.

### Other test runners

- **jest**: `"test:coverage": "jest --coverage"`, and in `jest.config.js`:
  `coverageThreshold: { global: { lines: 90, functions: 90, branches: 85, statements: 90 } }` with
  `collectCoverageFrom: ['src/**/*.{ts,tsx}', '!**/*.d.ts']` (so untested files count).
- **bun test**: `"test:coverage": "bun test --coverage"`, and in `bunfig.toml`:
  `[test]` `coverageThreshold = { lines = 0.9, functions = 0.9 }` (fractions, not percents). A miss is
  quiet: Bun prints the table and exits 1 without naming the threshold.

### Other package managers

Swap `npx` / `npm run` in `lefthook.yml` and the `ci` script for `pnpm exec` / `pnpm run`,
`bunx` / `bun run` or `yarn` / `yarn run`. In `ci.yml`, replace the setup and install steps (the
comment above `setup-node` says how) and use a frozen-lockfile install. Bun doesn't run dependency
install scripts by default, so keep `prepare` (it's what installs the hooks there).

### Coming from husky

Remove husky first: two hook managers fight over the same hooks. husky sets `core.hooksPath`, and while
it's set git never reads the hooks lefthook installs. Run `git config --unset core.hooksPath`, delete
`.husky/`, then `npx lefthook install --force`.

### Monorepos

Put `typecheck` and `test:coverage` in each package with its own thresholds. With turbo, replace the
`typecheck` and `test` jobs with one job running `npx turbo run typecheck test:coverage --affected`,
which checks the changed packages and everything that depends on them.

## Files

```
.github/workflows/ci.yml        CI: the same checks, repo-wide, plus commit history and PR title
.github/workflows/gate-guard.yml    judges pull requests from the default branch
guard/                          what the guard looks for, with its tests
guard.config.json               which files it protects, and whose approval counts
lefthook.yml                    the hooks
scripts/hooks/check-secrets.sh  secrets scan (staged blobs; CI passes it every tracked file)
scripts/hooks/check-commit-msg.sh   one commit message, or --text for a PR title
scripts/hooks/check-commits.sh  every commit message in a range (CI and npm run ci)
scripts/hooks/check-file-size.sh    soft warning for long files
scripts/prove.sh                proves the gate on a fresh copy
biome.json                      format and lint rules
tsconfig.json                   strict compiler options (tsconfig.build.json for the build)
vitest.config.ts                tests and the coverage floor
src/                            example code and tests: replace with yours
```

## License

MIT. See [LICENSE](LICENSE).
