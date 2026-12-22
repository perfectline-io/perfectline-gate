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
import { changedFiles, gitIn } from './git.ts';
import { describeOldTests, type OldFile, oldTests, readReport } from './old-tests.ts';
import { parseSettings } from './settings.ts';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const git = gitIn(root);

function runIn(folder: string, files: OldFile[], tests: string[]): string {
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
  return describeOldTests(readReport(JSON.parse(readFileSync(output, 'utf8')), folder, tests));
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

function main(args: string[]): void {
  const [base = 'origin/main', head = 'HEAD'] = args.filter((arg) => arg !== '--strict');
  const { tests: globs } = parseSettings(readFileSync(join(root, 'guard.config.json'), 'utf8'));
  const files = oldTests(changedFiles(git, base, head), globs);
  const tests = files.map(({ path }) => path).filter((path) => !path.endsWith('.snap'));
  if (tests.length === 0) {
    report('No existing test was changed.', false);
    return;
  }
  // Resolved, because the runner reports real paths and the temp folder can be a link.
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'old-tests-')));
  const folder = join(temp, 'repo');
  try {
    git('worktree', 'add', '--quiet', '--detach', folder, head);
    const text = runIn(folder, files, tests);
    const failed = !text.startsWith('The old versions');
    report(text, failed);
    process.exitCode = failed && args.includes('--strict') ? 1 : 0;
  } finally {
    rmSync(temp, { recursive: true, force: true });
    git('worktree', 'prune');
  }
}

main(process.argv.slice(2));
