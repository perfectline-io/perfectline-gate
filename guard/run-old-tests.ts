// npm run old-tests -- [base] [head]   origin/main and HEAD by default
// Runs the tests that a change edited, moved or deleted, as they were before, against the new
// code. It only reports: a deliberate change in behaviour makes old tests fail too. With
// --strict it exits 1 when one fails.
//
// This runs the code of the change, so it never belongs in a job that has rights or secrets.

import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { changedFiles, gitIn, read } from './git.ts';
import {
  describeOldTests,
  hasFailures,
  type OldFile,
  type OldTestResult,
  oldTests,
  readReport,
  testsToRun,
} from './old-tests.ts';
import { parseSettings } from './settings.ts';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const git = gitIn(root);

function runIn(folder: string, files: OldFile[], tests: string[]): OldTestResult {
  symlinkSync(join(root, 'node_modules'), join(folder, 'node_modules'), 'junction');
  for (const { path, source } of files) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), source);
  }
  const output = join(folder, '.old-tests.json');
  const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs');
  const args = [vitest, 'run', '--reporter=json', `--outputFile=${output}`, ...tests];
  // CI=1 keeps Vitest from writing snapshots that are missing.
  const run = spawnSync(process.execPath, args, {
    cwd: folder,
    encoding: 'utf8',
    env: { ...process.env, CI: '1' },
  });
  if (!existsSync(output)) {
    throw new Error(`Vitest did not run:\n${run.stdout}${run.stderr}`);
  }
  return readReport(JSON.parse(readFileSync(output, 'utf8')), folder, tests, run.status);
}

function report(text: string, failed: boolean): void {
  process.stdout.write(`${text}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `~~~text\n${text.replaceAll('~~~', '~ ~ ~')}\n~~~\n`,
    );
  }
  if (failed && process.env.GITHUB_ACTIONS) {
    process.stdout.write(
      '::warning title=Old tests fail on the new code::Open this job to see which, and check that each is a change you want.\n',
    );
  }
}

/** Which files were tests before the change: it may have moved them out of today's patterns. */
function oldGlobs(base: string, head: string): string[] {
  const before = git('merge-base', base, head).trim();
  const settings = read(git, before, 'guard.config.json');
  return parseSettings(settings || readFileSync(join(root, 'guard.config.json'), 'utf8')).tests;
}

function main(args: string[]): void {
  const [base = 'origin/main', head = 'HEAD'] = args.filter((arg) => arg !== '--strict');
  const files = oldTests(changedFiles(git, base, head), oldGlobs(base, head));
  const tests = testsToRun(files);
  if (tests.length === 0) {
    report('No existing test was changed.', false);
    return;
  }
  // Resolved, because the runner reports real paths and the temp folder can be a link.
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'old-tests-')));
  const folder = join(temp, 'repo');
  try {
    git('worktree', 'add', '--quiet', '--detach', folder, head);
    const result = runIn(folder, files, tests);
    const failed = hasFailures(result);
    report(describeOldTests(result), failed);
    process.exitCode = failed && args.includes('--strict') ? 1 : 0;
  } finally {
    rmSync(temp, { recursive: true, force: true });
    git('worktree', 'prune');
  }
}

main(process.argv.slice(2));
