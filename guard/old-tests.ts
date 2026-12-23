// The tests as they were, against the code as it is now. A test that passed before and fails
// here was edited along with the behaviour it checks: on purpose, or to hide a bug.

import { testMatcher } from './paths.ts';
import { plain } from './report.ts';
import type { ChangedFile } from './types.ts';

export interface OldFile {
  path: string;
  source: string;
}

/** The files to put back: changed, moved and deleted tests, and the snapshots they compare with. */
export function oldTests(files: ChangedFile[], globs: string[]): OldFile[] {
  const isTest = testMatcher(globs);
  return files.flatMap(({ path, previousPath, before }) => {
    const oldPath = previousPath ?? path;
    return before !== null && (isTest(oldPath) || oldPath.endsWith('.snap'))
      ? [{ path: oldPath, source: before }]
      : [];
  });
}

/** The tests to run: those put back, and those whose snapshot is. */
export function testsToRun(files: OldFile[]): string[] {
  const paths = files.map(({ path }) =>
    path.replace(/(?:^|(?<=\/))__snapshots__\/([^/]+)\.snap$/, '$1'),
  );
  return [...new Set(paths)];
}

/** What `vitest run --reporter=json` writes, as far as it is needed here. */
export interface RunnerReport {
  testResults: {
    name: string;
    status?: string;
    message?: string;
    assertionResults: { fullName: string; status: string; failureMessages?: string[] | null }[];
  }[];
}

export interface OldTestResult {
  passed: number;
  /** Skipped by the old version itself, so they say nothing. */
  skipped: number;
  failed: { path: string; test: string; reason: string }[];
  /** Files with an error outside their tests, for example because what they import is gone. */
  broken: { path: string; reason: string }[];
}

function firstLine(text: string | undefined): string {
  return (text ?? '').trim().split('\n')[0] ?? '';
}

/** `folder` is where the tests ran; the runner's paths start with it. `ended` is its exit code. */
export function readReport(
  report: RunnerReport,
  folder: string,
  testPaths: string[],
  ended: number | null,
): OldTestResult {
  const result: OldTestResult = { passed: 0, skipped: 0, failed: [], broken: [] };
  for (const path of testPaths) {
    const file = report.testResults.find(({ name }) => name === `${folder}/${path}`);
    if (file === undefined || file.assertionResults.length === 0) {
      const reason = firstLine(file?.message) || 'The test runner did not run this file.';
      result.broken.push({ path, reason });
      continue;
    }
    for (const { fullName, status, failureMessages } of file.assertionResults) {
      if (status === 'failed') {
        result.failed.push({ path, test: fullName, reason: firstLine(failureMessages?.[0]) });
      }
      result.passed += status === 'passed' ? 1 : 0;
      result.skipped += status === 'passed' || status === 'failed' ? 0 : 1;
    }
    // A hook around all tests can fail while each test passes.
    const hasFailure = file.assertionResults.some(({ status }) => status === 'failed');
    if (file.message || (file.status === 'failed' && !hasFailure)) {
      const reason = firstLine(file.message) || 'Something outside its tests failed.';
      result.broken.push({ path, reason });
    }
  }
  if (ended !== 0 && !hasFailures(result)) {
    const reason = 'It reported an error outside the tests: run `npm run old-tests` to see it.';
    result.broken.push({ path: 'The test runner', reason });
  }
  return result;
}

export function hasFailures({ failed, broken }: OldTestResult): boolean {
  return failed.length > 0 || broken.length > 0;
}

export function describeOldTests(result: OldTestResult): string {
  const { passed, skipped, failed, broken } = result;
  if (!hasFailures(result) && passed === 0) {
    return `The old versions of the changed tests are all skipped (${skipped}), so they say nothing about the new code.`;
  }
  const also = skipped > 0 ? `, ${skipped} skipped` : '';
  if (!hasFailures(result)) {
    return `The old versions of the changed tests still pass (${passed}${also}).`;
  }
  const lines = [
    `Old tests against the new code: ${passed} pass, ${failed.length} fail, ${broken.length} files can't run${also}.`,
    'Is each of these a change you want, or does an edited test hide a bug?',
    ...failed.map(
      ({ path, test, reason }) => `  ${plain(path)}: ${plain(test)}\n    ${plain(reason)}`,
    ),
    ...broken.map(({ path, reason }) => `  ${plain(path)} can't run\n    ${plain(reason)}`),
  ];
  return lines.join('\n');
}
