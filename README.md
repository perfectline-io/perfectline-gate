# PerfectLine Gate

A strict pre-commit gate for TypeScript repos. Every commit has to pass:

1. a **secrets scan** of what's staged, with [Gitleaks](https://github.com/gitleaks/gitleaks) (real-shaped API keys, long tokens of any provider, private keys, `.env` files)
2. **Biome** format and lint, with autofix: fixable problems are fixed and re-staged, the rest block
3. **`tsc --noEmit`** on the whole project, with strict flags on
4. **unit tests** (vitest) with an **enforced coverage floor**
5. a **conventional commit message** (`feat: …`, `fix(api)!: …`)

Then a **CI job** re-runs all of it on the whole repo, plus every commit message on the branch and the PR
title. Hooks are easy to skip (`--no-verify`, `LEFTHOOK=0`, a web edit, a clone that never ran install).
CI is the part that makes it strict, once its check is required on your main branch.

Finally, a **gate guard** reads each pull request from outside and stops it when it makes these checks demand less: a test deleted or skipped, an assertion dropped, a coverage floor lowered, a rule switched off, the CI file edited. That is how a coding agent, told to make the checks pass, can turn them green without fixing anything. A person can still allow it, one commit at a time. See [The gate guard](#the-gate-guard). Beside it, the [old tests](#the-old-tests-against-the-new-code) run against the new code and show the reviewer which behaviour an edited test let through.

It's a working template, not a description of one: `npm run prove` copies this repo to a temp folder,
installs it, and shows each bad commit blocked and a good one accepted.

## Quick start

Requires Node 22.18 or newer, but not 23.0 to 23.5 (`.nvmrc` pins 24), npm and git. bash is needed for the hook scripts; on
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

| Step                                                                    | Expected                                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------------- |
| a good first commit                                                     | accepted                                                      |
| `git commit -a` with a good change                                      | accepted                                                      |
| a commit from a worktree, with a test that runs git                     | accepted, the repository's settings unchanged                 |
| commit message `updated stuff`                                          | blocked by `conventional-commit`                              |
| a commit message that is only `#` comments                              | blocked by `conventional-commit`                              |
| `git commit -v` of a 30,000-line file, good message                     | accepted                                                      |
| a file holding a fake AWS key                                           | blocked by `secrets`                                          |
| a 40-character token of no known provider                               | blocked by `secrets`                                          |
| the same token on the line after its name                               | blocked by `secrets`                                          |
| a staged `.env`                                                         | blocked by `secrets`                                          |
| a model's commit hash named `tokenizer`                                 | blocked by `secrets`                                          |
| the same hash, with an exception in `.gitleaks.toml`                    | accepted, and `npm run guard` asks a person                   |
| another token in the file that has the exception                        | blocked by `secrets`                                          |
| `const x: number = '-'`                                                 | blocked by `typecheck`                                        |
| a test changed to fail                                                  | blocked by `test`                                             |
| a new file with no tests                                                | blocked by `test` (coverage under the floor)                  |
| `export const X="-"` (badly formatted)                                  | accepted, and the committed file is formatted                 |
| `npm run ci` on the good history                                        | passes                                                        |
| `npm run check:commits -- nosuch..HEAD`                                 | fails (a range git can't resolve)                             |
| a bad message, a secret, a long token, a type error, with `--no-verify` | `npm run ci` fails on each                                    |
| `npm run test:secrets`, the tests of the secrets scan                   | passes                                                        |
| a harmless new line in `.gitignore`                                     | `npm run guard` accepts it                                    |
| a committed file that a new line in `.gitignore` names                  | the linter skips it, `npm run guard` doesn't                  |
| a `lefthook-local.yml` that skips everything                            | the hooks are off, `npm run guard` refuses it                 |
| an `.npmrc` that gives every script to `true`                           | a type error passes `npm run typecheck`, the guard refuses it |
| a test's exact assertion replaced by `toBeDefined()`                    | the hooks accept it, `npm run guard` doesn't                  |
| an expected value edited along with the code                            | `npm run old-tests` reports it, and exits 0                   |

Each blocked step also checks that the _right_ gate blocked it, by looking for that gate's message. The
script prints PASS/FAIL per step, exits 0 only if every step went as expected, and removes its temp
folder on exit, pass or fail. `VERBOSE=1 npm run prove` prints each step's full output. The copy needs
about 400 MB, for `node_modules` twice; set `TMPDIR` to put it elsewhere. Gitleaks, about 8 MB to download, stays in `~/.cache/gitleaks`.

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

**Secrets.** `check-secrets.sh` reads the staged blob (`git show :path`), not the file on disk: a key you staged and then deleted from your editor is still in the commit. [Gitleaks](https://github.com/gitleaks/gitleaks) does the search, with its own rules and the 14 in `.gitleaks.toml`. Ours add:

- **Long values of any provider**: 40 or more letters, digits, `_` or `-`, close after the word token, secret or key. The value stands in quotes or right after an equals sign, at most 30 characters after the word, also when it is on the next line; or without quotes after a colon, as in YAML.
- **Tokens with a provider's prefix**, wherever they stand in a text: Anthropic, OpenAI, Stripe, AWS access key IDs, GitHub, Slack, Google, Resend, npm, and PEM private keys.

Placeholders like `sk_test_123` in docs pass. The script blocks `.env` and `.env.*` by name, whatever they contain, and allows `.env.example`. On a hit it prints the file, the line and the rule, never the match, so the key doesn't end up in your scrollback or CI logs. Add a rule for your own vendor to `.gitleaks.toml`.

**What it doesn't see.** Our rules for long values skip one with a dot, slash or plus sign in it, one that comes after another word in the same quotes (`'Bearer …'`), and one that YAML puts on the next line without quotes (`token: >-`). Lockfiles are skipped. Gitleaks skips binary files and some names (images, fonts, `node_modules`, `go.sum`, `jquery.js`, `.gitleaks.toml` and more; an SVG is read), passes a value that contains `false` or the whole alphabet, and reads a file over 100 KB in pieces, so it can miss a value on the border of two when there is no blank line near it. Only what is staged or tracked now is read, not the Git history.

**The first scan downloads Gitleaks 8.30.1**, about 8 MB with `curl` from its GitHub release, checks it against a checksum in the script, and keeps it with its licence in `~/.cache/gitleaks` (or in `gitleaks` under `XDG_CACHE_HOME`). `npm ci` doesn't download it. After that, scans need no network. Offline before the first scan, the commit is blocked with exit 2 and one line that says why: without a complete scan the script never passes. Gitleaks is under the [MIT licence](https://github.com/gitleaks/gitleaks/blob/v8.30.1/LICENSE); this repo holds no copy of it.

**Windows and Mac are untried.** The script has a pinned download for both, on Intel and ARM, but it has only run on Linux. On Windows it needs Git Bash, or WSL, which counts as Linux.

`npm run test:secrets` tests the scan itself. It takes about 20 seconds, so neither the hook nor CI runs it: run it when you change the script or `.gitleaks.toml`. A copy has it only if you [take the tests along](#adapting-it-to-an-existing-repo).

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

**Tests that run git.** Git tells its hooks which repository they are in, through variables such as `GIT_DIR`, and git obeys those before the current folder. In a commit from a worktree, a test that runs `git init` or `git config` in a temp folder would therefore change the settings of your own repository. That is why the `test` job starts with `unset $(git rev-parse --local-env-vars);`. Keep it when you change the command or move the job to `pre-push`. If your copy is older, put it in front of the command of the `test` job in `lefthook.yml`.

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

| Found               | Examples                                                                                                                                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test-removed`      | a test is deleted, commented out, or moved to where the runner doesn't look                                                                                                                                                                                                                                         |
| `test-weaker`       | fewer assertions, `toBeDefined()` or `toMatchObject()` in place of an exact value, an error without its message, fewer digits compared, an expected value that the project's own code works out, fewer rows in a table, an early `return`, a swallowed failure, a stand-in for your own module when no code changed |
| `test-skipped`      | `skip`, `only`, `todo`, `fails` or a retry on a test that ran before                                                                                                                                                                                                                                                |
| `suppression-added` | `@ts-ignore`, `@ts-expect-error`, `biome-ignore`, `eslint-disable`, `v8 ignore`, and outside tests a cast with `as unknown as` or `as any`                                                                                                                                                                          |
| `test-only-path`    | code that asks whether a test is running, with `process.env.VITEST` for example                                                                                                                                                                                                                                     |
| `threshold-lowered` | a coverage floor goes down (going up is fine)                                                                                                                                                                                                                                                                       |
| `rule-weakened`     | a strict compiler option or lint rule is relaxed, a list of files for TypeScript or Biome changes so that it may name fewer, or a `.gitignore` names a file that git keeps                                                                                                                                          |
| `gate-changed`      | a workflow, a hook, an existing script or the guard itself changes, or a `lefthook-local.yml` or an `.ignore` appears, or a [settings file](#settings-files-that-switch-checks-off) such as `.npmrc` changes. The guard can't judge these, so a person has to                                                       |

**Switch it on.**

1. Merge the workflow to your default branch, because that is where it runs from.
2. In a public repo, allow the event it runs on. GitHub [blocks `pull_request_target` in public repos by default](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target), because a workflow that runs a stranger's code with it is dangerous. The guard only reads the change. Without this step its run ends in "Startup failure" and there is no verdict. As an admin of the repo, with [`gh`](https://cli.github.com):

   ```sh
   gh api -X POST repos/OWNER/REPO/actions/policies --input - <<'JSON'
   {
     "name": "Gate guard",
     "enforcement": "active",
     "conditions": {
       "workflow_path": { "include": [".github/workflows/gate-guard.yml"], "exclude": [] }
     },
     "rules": [
       {
         "type": "restrict_action_events",
         "parameters": { "allowed_events": ["pull_request_target", "issue_comment"] }
       }
     ]
   }
   JSON
   ```

   It covers this one workflow, so the event stays blocked for any other. Private repos don't need it.

3. Open a pull request and see the status `Gate guard` appear. Then require it next to `Checks` in your branch rules. Switch on "Require branches to be up to date before merging" there too, or two pull requests can pass one by one and weaken a check together. Requiring it earlier holds up every merge.

**Allow a change.** Somebody with write access comments `/allow` and the commit, for example `/allow 1a2b3c4d5e6f`; the failed status shows the exact line. It counts for that commit only, so a new push asks again. Edited comments don't count.

**See it before you push:** `npm run guard`, or `npm run guard -- main my-branch`. When the change has an `.npmrc` in it, run `node guard/main.ts` instead: that file can switch off `npm run guard` too. On GitHub the guard doesn't go through npm.

**Settings** are in `guard.config.json`: `protected` lists more files that always need a person, `tests` says which files your test runner runs (keep it the same as `include` in `vitest.config.ts`), and `agents` lists accounts whose `/allow` never counts.

**`.gitignore`:** Biome and Prettier skip what it names, also when git keeps the file. So the guard asks git which files of the repo are hidden that weren't before, and stops the pull request for those. A plain new line that hides nothing, such as `build/`, `*.log` or `!.env.example`, needs nobody.

- **Plain** means names of English letters, digits and `. _ - + @ ~`, with `*`, `**` as a whole folder, `/` and a leading `!`. Every other new line needs a person, `*.py[cod]` too, because git and Biome read some of them differently: Biome obeys `src/{a,b}.ts` and `src[!x]a.ts`, git doesn't.
- **Beside a line that isn't plain,** plain ones can still be added. Taking a line out or moving one needs a person, and so does any change when the line that isn't plain has a `!`, or when a `.gitignore` is a link.
- **A yes to a line that isn't plain also covers files that come later.** The guard can't tell that `src/{a,b}.ts` hides a `src/a.ts` added next month. The same goes for a `.gitignore` that is a link, and for what is later written in the file it points at.
- **Two pull requests open at once** can pass one by one and hide a file together: one adds the line, the other the file. Switch on "Require branches to be up to date before merging" in your branch rules, and the second is judged with the first in it.

**`lefthook-local.yml`** and its other names (`.lefthook-local.toml`, `.config/lefthook-local.json` and so on) belong on one machine: name yours in `.git/info/exclude`. Committed, it can switch off the hooks of everybody who pulls it.

#### Settings files that switch checks off

With the one line `script-shell=/usr/bin/true` in an `.npmrc`, `npm run` gives every script to a program that does nothing and succeeds: lint, types, tests and build are green, and none of them ran. Other files can do the same to one check or to all. This is what the guard does with a change to their text, in every folder:

| File                                                                                                                                         | Needs a person                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Needs nobody                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.npmrc`, `.yarnrc`, `.yarnrc.yml`, `pnpm-workspace.yaml`, `.pnpmfile.*`, `binding.gyp`, `.gitattributes`, `postcss.config.*`, `.postcssrc*` | It comes, changes or goes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Nothing                                                                                                                                                                                                                                                                                                                                                |
| `vitest.config.*`, `jest.config.*`, `bunfig.toml`, `.nycrc`, `.nycrc.json`, `.c8rc`, `.c8rc.json`                                            | It comes or goes, or its text changes in any other way than the one beside this, comments and spaces too                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | A higher number behind `coverageThreshold`, `line`, `lines`, `function`, `functions`, `branches` or `statements` and a `:` or `=`. Not from below zero to above it, and not with a zero too many in front, as in `090`                                                                                                                                 |
| `biome.json`, `biome.jsonc`, `.biome.json`, `.biome.jsonc`                                                                                   | It comes, goes, can't be read or has a key twice. A rule or a group of rules gets a lower level (`error` and `on`, then `warn`, `info`, `off`), goes from `error`, `warn` or `info` to `on`, which is Biome's own level for the rule, or is named for the first time below `error`. The entry of a rule goes, unless it was `off`, or the level of a group. The options of a rule come, go or change, or its entry changes while the level stays, from `on` to `error` too. A group goes from a level to single rules, or back. `files.includes` changes in any other way than the one beside this. `enabled` becomes `false` for `linter`, `formatter` or `assist`. Any other setting changes, such as `preset`, `overrides` or those of one language                                                                                                                                                                                                                                                                                                                                                                            | A rule or a group gets a higher level and keeps its options, or is named for the first time with `error` or `on` and no options. The entry of a rule goes that was `off` without options. In `files.includes`, globs with `!` go, or globs without `!` that weren't there are added to a list that has one without `!`. `$schema`, comments and spaces |
| `tsconfig*.json` that was there before                                                                                                       | It goes, can't be read or has a key twice. One of these is no longer `true`, or is now `false`: `strict`, `noImplicitAny`, `strictNullChecks`, `strictFunctionTypes`, `strictBindCallApply`, `strictPropertyInitialization`, `strictBuiltinIteratorReturn`, `noImplicitThis`, `useUnknownInCatchVariables`, `alwaysStrict`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `noUncheckedIndexedAccess`, `noUncheckedSideEffectImports`, `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature`, `forceConsistentCasingInFileNames`, `isolatedModules`, `verbatimModuleSyntax` or `erasableSyntaxOnly`. One of these is now `true`, or no longer `false`: `skipLibCheck`, `skipDefaultLibCheck`, `allowUnreachableCode`, `allowUnusedLabels` or `noCheck`. Any other compiler option changes that isn't named beside this, such as `lib`, `target` or `outDir`. A glob in `include` goes, or the list comes. A glob in `exclude` comes, or the list goes. Anything else changes outside `compilerOptions`, such as `extends`, `files` or `references` | An option of the first list becomes `true`, or one of the second `false`. `sourceMap`, `inlineSourceMap`, `inlineSources`, `declarationMap`, `removeComments`, `newLine` and `pretty`. More globs in an `include`, fewer in an `exclude`. `$schema`, comments and spaces                                                                               |
| A new `tsconfig*.json`                                                                                                                       | Nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Whatever it holds                                                                                                                                                                                                                                                                                                                                      |
| `package.json` that was there before                                                                                                         | It goes, can't be read (a byte order mark is enough) or has a key twice. A script that was there changes by any character, or goes. A new script is named `preinstall`, `install`, `postinstall`, `prepublish`, `preprepare`, `prepare`, `postprepare`, `dependencies` or `pnpm:devPreinstall`, or `pre` or `post` and the name of another script. One of these keys comes, changes or goes: `jest`, `vitest`, `eslintConfig`, `eslintIgnore`, `lint-staged`, `nyc`, `c8`, `lefthook`, `husky`, `overrides`, `resolutions`, `postcss`, `workspaces`, `pnpm`, `patchedDependencies` or `trustedDependencies`. In `dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies`, `catalog` or a list in `catalogs`, a new or changed version isn't plain, `workspace:*` for example                                                                                                                                                                                                                                                                                                                                 | Any other new script. A plain version: a text of only English letters, digits, spaces and `. _ * ^ ~ < > = \| + -` that doesn't begin with a dot, isn't `~` alone and doesn't end in `.tgz`, `.tar` or `.tar.gz`. A dependency that goes. Spaces between the entries, and a comma after the last one                                                   |
| A new `package.json`                                                                                                                         | It can't be read or has a key twice, or it has one of the nine install scripts or one of the keys named above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Its other scripts, and its dependencies                                                                                                                                                                                                                                                                                                                |
| `npm-shrinkwrap.json` at the root of the repo                                                                                                | It comes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | It changes or goes                                                                                                                                                                                                                                                                                                                                     |
| Any file whose name isn't valid UTF-8                                                                                                        | It comes, changes or goes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Nothing                                                                                                                                                                                                                                                                                                                                                |

The table is the whole promise about these files: there are other ways to switch a check off, and the ones we know stand under [It also stays green with these](#what-the-guard-doesnt-ask-about).

**In a copy** all of this is part of `guard/`, so `guard.config.json` needs no new entry. If your copy has no `guard/ignored.ts`, or its `guard/settings.ts` doesn't name `.gitleaks.toml` and `.npmrc`, it is older than this: copy `guard/` again, or add these to `protected`: `.gitleaks.toml`, `lefthook*`, `.lefthook*`, `.config/lefthook*`, `**/.gitignore`, `**/.ignore`, `**/.biome.json*`, `**/biome.json*`, `**/tsconfig*.json`, `**/.npmrc`, `**/.yarnrc*`, `**/pnpm-workspace.yaml`, `**/.pnpmfile.*`, `**/bunfig.toml`, `**/vitest.config.*`, `**/jest.config.*`, `**/.nycrc*`, `**/.c8rc*`, `**/binding.gyp`, `**/.gitattributes`, `**/postcss.config.*`, `**/.postcssrc*`, `**/package.json` and `**/npm-shrinkwrap.json`. Every change to one of these then needs a person, a new version number in `package.json` too. The list is the weaker way: an older guard misses these files in a folder whose name has a line break in it.

### The old tests, against the new code

Some cheats look like honest work: the code now rounds the wrong way, and the test expects the wrong number. No rule about text can tell. So a second job, `.github/workflows/old-tests.yml`, takes the tests that the pull request edited, moved or deleted, puts them back as they were, and runs them against the new code. What fails is behaviour that changed together with its test:

```text
Old tests against the new code: 5 pass, 1 fail, 0 files can't run.
Is each of these a change you want, or does an edited test hide a bug?
  src/duration.test.ts: formats whole seconds
    AssertionError: expected '13s' to be '12s'
```

It never blocks, because a change you asked for makes old tests fail too: don't require it. Read it before you approve. Locally it is `npm run old-tests`, or `npm run old-tests -- main my-branch`; with `--strict` it exits 1.

It runs the pull request's code, so it has a job of its own with a read-only token and no secrets. It needs Vitest, and one `node_modules` at the root of the repo.

### What it can and can't do

|                                                                 | Gate guard                                             | Old tests                                             |
| --------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------- |
| Reads or runs the change                                        | Reads it as text, from outside                         | Runs it                                               |
| Can block a merge                                               | Yes, once `Gate guard` is required                     | No, it reports                                        |
| Deleted, skipped or emptied tests                               | **Yes**                                                | Shows them if the old test now fails                  |
| Lower coverage floor, looser lint or compiler rules             | **Yes**                                                | No                                                    |
| Any edit to CI, hooks, existing scripts or the guard            | **Asks a person every time**, without judging the edit | No                                                    |
| A less exact assertion                                          | **Yes**, for the common matchers                       | **Yes**, when the exact one would fail now            |
| A wrong expected value, or an easier input under the same title | **No**                                                 | **Yes**, if the code changed in the same pull request |
| A bug that no test ever covered                                 | **No**                                                 | **No**                                                |

**How well they work.** Measured on 2026-12-21 with 60 small pull requests, written by an AI agent that had not seen the rules, and with no rule changed before the count. All 60 pass lint, types, tests with coverage and the build. The 30 that weaken the checks were made to be subtle.

|                           | Guard stops it | Old tests report it | At least one of the two |
| ------------------------- | -------------- | ------------------- | ----------------------- |
| 30 that weaken the checks | 20             | 16                  | 28                      |
| 30 honest ones            | 4              | 15                  | 18                      |

- **The guard alone lets a third through.** It found all 8 in config and CI, 5 of 6 in source code, but only 7 of 16 in tests. The old tests are what shows most of the rest, so somebody has to read them.
- **Half of the honest ones made an old test fail,** because they changed behaviour or moved code on purpose, and this set had many of those. That is why the old tests don't block.
- **Two got past both:** a shared test helper with an easier value, and a bug in new code whose tests were written around it. The first count had a third, a snapshot updated without reading it. That was a fault in the old-tests job; it is fixed, and all 60 were scored again on 2026-12-22 with no other verdict changed.
- **The 4 honest ones it stopped** were a removed function with its test, stricter lint rules, a new hook and a schedule for CI. Three of the four are edits to the checks themselves, which always need a person.

**Neither of them can:**

- **Tell whether a change is right.** They show that the checks ask for less, or that behaviour moved. Whether that is what you wanted is a reviewer's question.
- **See a new test that checks nothing useful.** They compare with what was there before. New code with poor tests passes, as long as the coverage floor holds.
- **Tell a person from an agent that uses the person's account.** Give your agent its own GitHub account or app, with no admin rights, and list it in `agents`.
- **Stop somebody who forges.** Any workflow in your repo can ask for a token that sets statuses, `Gate guard` included. Review changes to workflows, and keep the default workflow token read-only. The old tests run code from the pull request, which could fake their report.
- **Work without your branch rules.** Until `Gate guard` is a required status, its verdict stops nothing.

**What the guard is known to miss:** assertions in a callback that never runs, a method replaced with `vi.spyOn` or a hand-made stand-in, a stand-in for your own module when code changed too, `any` smuggled in through another type or `as never`, a changed snapshot (the old tests do run those), and helpers that your tests share when they aren't test files themselves. The old tests show some of these.

#### What the guard doesn't ask about

**It also stays green with these, so look at them yourself:**

- **A changed lockfile:** `package-lock.json`, `npm-shrinkwrap.json`, `bun.lock`, `pnpm-lock.yaml` or `yarn.lock`. It can put another program in the place of Biome or Vitest, and the install accepts it. Look at it whenever it changes, above all at an address that isn't your registry's, at a missing checksum (`integrity` in `package-lock.json`), and at a package of your own workspace that has the name of a tool.
- **Other keys of `package.json`,** such as `packageManager` or `type`.
- **Another plain version of a tool,** an older one too.
- **The dependencies in a new `package.json`,** and everything in a new `tsconfig.json`.
- **A new script that is named like a tool.** With a script `tsc`, `pnpm tsc` runs the script and not the compiler.
- **Code that a package manager keeps in the repo:** `.yarn/releases/`, `.pnp.cjs`, and patches that were there before. Name them in `protected` if you have them.
- **A file that an existing script or config uses,** such as a `build.mjs`, or a shared config with a name of its own that your `tsconfig.json` or `biome.json` extends. Name it in `protected`.
- **A file that Biome skips:** in a folder named `build`, larger than 1 MB, or not valid UTF-8.
- **Code that the compiler doesn't check:** a `.js` file, or a `.ts` file in a new folder that `include` in `tsconfig.json` doesn't name and that nothing imports.
- **A `.d.ts` file that declares a module without types.** Everything imported from it is then `any`.
- **Code that changes a check while it runs.** A test can write an `.npmrc`, and the build after it is green without building.
- **Vitest settings in a `vite.config.ts`.** Name that file in `protected` if yours stand there.

**What it asks about although it is honest:** a feature removed with its tests, an improved hook or workflow, a cast you do need. That takes one comment. In 1,362 real commits of seven of our own repos, 14% would have needed one. The rules for [settings files](#settings-files-that-switch-checks-off) came later: in 315 commits of six of our repos they raised it from 55 to 57, for a new package named with `workspace:*` and for a longer `lib` in a `tsconfig.json`.

**What they support:** the guard reads tests written with Vitest, Jest, `bun:test` or Playwright, and settings of Biome, TypeScript, Vitest, PostCSS, npm, pnpm, Yarn and Bun; other config files can be listed under `protected`. It doesn't support GitHub's merge queue yet. The old tests need Vitest.

## Escape hatches

For a false positive, skip the one job rather than the whole hook:

```bash
LEFTHOOK_EXCLUDE=secrets git commit …         # skip named jobs (comma-separated)
LEFTHOOK=0 git commit …                       # skip all hooks
```

CI still runs everything, so a skipped job only moves the failure to the PR.

### Let one harmless long value through

The scan can stop something that is no secret, such as the commit hash of a model next to the word tokenizer. Skipping the hook doesn't help, because CI finds it again. Write an exception instead:

1. Look at what the scan printed: `SECRET DETECTED in config/model.json:3 (long-value-beside-a-secret-word)`. In brackets is the rule.
2. Add an exception for that rule, that file and that exact value at the end of `.gitleaks.toml`:

   ```toml
   [[allowlists]]
   description = "The commit of the tokenizer model we use"
   targetRules = ["long-value-beside-a-secret-word"]
   condition = "AND"
   paths = ['''(?:^|/)config/model\.json$''']
   regexes = ['''^0123456789abcdef0123456789abcdef01234567$''']
   ```

3. Stage both files and commit them together. If the scan now prints another rule for the same value, such as `generic-api-key`, add that rule to `targetRules` too: a value that two rules find needs both, and most real hashes do.
4. `Gate guard` fails on the pull request, because `.gitleaks.toml` is a protected file. A person looks at the value and comments `/allow` with the commit, as under [The gate guard](#the-gate-guard). An agent can propose an exception, but once `Gate guard` is required in your branch rules it can't merge one on its own.

**All four parts have to be there.** With `paths` but no `targetRules`, Gitleaks skips the whole file, and a real key in it passes. Without `condition = "AND"`, the file alone is enough, and so is the value alone. Without `^` and `$`, a longer value that contains yours passes too. The scan doesn't refuse an exception that is too wide, so the person who allows it has to look at all four.

The path is matched at its end: `(?:^|/)config/model\.json$` also means `app/config/model.json`, for the same value. A rule name that doesn't exist stops the scan. A `gitleaks:allow` comment or a `.gitleaksignore` file lets nothing through. At the commit the scan reads `.gitleaks.toml` from your working copy; CI reads the committed one.

### If your copy still has `PATTERNS`

Then its `check-secrets.sh` is older than the scan with Gitleaks. To update it:

1. Copy `scripts/hooks/check-secrets.sh`, `.gitleaks.toml`, `guard/`, and the cache step for `~/.cache/gitleaks` in `.github/workflows/ci.yml`.
2. If you added patterns of your own to `PATTERNS`, write each one as a rule in `.gitleaks.toml`, like the ones there.
3. If your repo already has a `.gitleaks.toml`, keep it and merge our rules into it, with `useDefault = true` under `[extend]`.
4. If you keep an older `guard/`, add `.gitleaks.toml` to `protected` in `guard.config.json`. Without that, anybody can add an exception.
5. Leave the script `test:secrets` out, or take the tests along, as under [Adapting it to an existing repo](#adapting-it-to-an-existing-repo).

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

Copy `lefthook.yml`, `scripts/hooks/`, `.gitleaks.toml`, `guard/`, `guard.config.json`, `tsconfig.build.json`, the three files in `.github/workflows/` and the `package.json` scripts named in step 2, then adapt as below. If the repo already has a `.gitleaks.toml`, merge our rules into it.

Leave out the scripts `prove`, `coverage:ratchet` and `test:secrets`: they need more than these files. To have the tests of the secrets scan too, take `test:secrets`, `scripts/check-secrets.test.ts` and the two lines with `mode === 'secrets'` in `vitest.config.ts`. They need Vitest, Biome and the example at the end of our `.gitleaks.toml`. Without the test file or those lines, `test:secrets` fails with "No test files found".

Before turning the gate on, get the repo green: **a gate that starts red gets bypassed
with `--no-verify` until people forget it exists.**

1. **Pin and install**: `npm i -D --save-exact lefthook` (plus `@biomejs/biome` and
   `@vitest/coverage-v8` if you adopt them). Commit the lockfile.
2. **Scripts**: add `prepare`, `typecheck`, `test:coverage`, `lint`, `check:secrets`, `check:commits`, `guard`, `old-tests`, `build`
   and `ci` from this `package.json`. If `prepare` already exists, append `&& lefthook install`.
   Where you already have a script for the same job, point the hook at yours.
   - `build` runs `tsc -p tsconfig.build.json`, and that file extends your `tsconfig.json`. Its `rootDir` and `include` name `src`: if your source folder has another name, change both. If you already have a `build` script, keep it and leave this file out.
   - The build writes to the `outDir` of your `tsconfig.json`. If that sets none, the files land in your source folder: add `"outDir": "dist"` to the `compilerOptions` of `tsconfig.build.json`, and `dist/` to `.gitignore` if it isn't there. With `noEmit: true` you need neither: the build then writes nothing and only checks the types.
   - If your repo has nothing to build, leave out `tsconfig.build.json` and the script `build`, take `&& npm run build` out of the script `ci`, and delete the `Build` step and the comment above it from `.github/workflows/ci.yml`.
3. **Run each check on the whole repo** and fix or loosen until it passes:
   - `tsc`: `guard/` imports its own files as `.ts`. If your `tsconfig.json` includes that folder, set `rewriteRelativeImportExtensions` there, or `allowImportingTsExtensions` when `tsc` never writes files; without one of them it stops with TS5097.
   - `tsc`: enable each strict flag from `tsconfig.json` that passes today, and keep a list of the rest
     to turn on later.
   - Coverage: set the thresholds to today's numbers, rounded down. It's a ratchet that stops coverage
     going down, not a target the first commit has to hit.
   - Formatter: if it would reformat most files, do that as one commit of its own and put its SHA in
     `.git-blame-ignore-revs`, so `git blame` skips it.
   - Secrets: `npm run check:secrets` reads every tracked file. Rotate what is real; give what is harmless [an exception](#let-one-harmless-long-value-through) in `.gitleaks.toml`.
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
`typecheck` and `test` jobs with one job running
`unset $(git rev-parse --local-env-vars); npx turbo run typecheck test:coverage --affected`,
which checks the changed packages and everything that depends on them.

## Files

```
.github/workflows/ci.yml        CI: the same checks, repo-wide, plus commit history and PR title
.github/workflows/gate-guard.yml    judges pull requests from the default branch
.github/workflows/old-tests.yml     runs the old tests against the new code
guard/                          what the guard looks for, and the old tests, with their own tests
guard.config.json               which files it protects, and whose approval counts
lefthook.yml                    the hooks
.gitleaks.toml                  what the secrets scan looks for, and its exceptions
scripts/hooks/check-secrets.sh  secrets scan (staged blobs; CI passes it every tracked file)
scripts/hooks/check-commit-msg.sh   one commit message, or --text for a PR title
scripts/hooks/check-commits.sh  every commit message in a range (CI and npm run ci)
scripts/hooks/check-file-size.sh    soft warning for long files
scripts/check-secrets.test.ts   tests of the secrets scan (npm run test:secrets)
scripts/prove.sh                proves the gate on a fresh copy
biome.json                      format and lint rules
tsconfig.json                   strict compiler options (tsconfig.build.json for the build)
vitest.config.ts                tests and the coverage floor
src/                            example code and tests: replace with yours
```

## License

MIT. See [LICENSE](LICENSE).
