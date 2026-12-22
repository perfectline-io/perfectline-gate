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
    message?: string;
    assertionResults: { fullName: string; status: string; failureMessages?: string[] | null }[];
  }[];
}

export interface OldTestResult {
  passed: number;
  failed: { path: string; test: string; reason: string }[];
  /** Files that could not run at all, for example because what they import is gone. */
  broken: { path: string; reason: string }[];
}

function firstLine(text: string | undefined): string {
  return (text ?? '').trim().split('\n')[0] ?? '';
}

/** `folder` is where the tests ran; the runner's paths start with it. */
export function readReport(
  report: RunnerReport,
  folder: string,
  testPaths: string[],
): OldTestResult {
  const result: OldTestResult = { passed: 0, failed: [], broken: [] };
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
    }
  }
  return result;
}

export function describeOldTests({ passed, failed, broken }: OldTestResult): string {
  if (failed.length === 0 && broken.length === 0) {
    return `The old versions of the changed tests still pass (${passed}).`;
  }
  const lines = [
    `Old tests against the new code: ${passed} pass, ${failed.length} fail, ${broken.length} files can't run.`,
    'Is each of these a change you want, or does an edited test hide a bug?',
    ...failed.map(
      ({ path, test, reason }) => `  ${plain(path)}: ${plain(test)}\n    ${plain(reason)}`,
    ),
    ...broken.map(({ path, reason }) => `  ${plain(path)} can't run\n    ${plain(reason)}`),
  ];
  return lines.join('\n');
}
