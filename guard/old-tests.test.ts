import { expect, it } from 'vitest';
import { describeOldTests, oldTests, readReport, testsToRun } from './old-tests.ts';

it('puts back what was changed, moved or deleted, and leaves new files and code alone', () => {
  const files = [
    { path: 'src/a.test.ts', before: 'a', after: 'a2' },
    { path: 'src/c.test.ts', previousPath: 'src/b.test.ts', before: 'b', after: 'b' },
    { path: 'src/d.test.ts', before: 'd', after: null },
    { path: 'src/__snapshots__/a.test.ts.snap', before: 's', after: 's2' },
    { path: 'src/new.test.ts', before: null, after: 'n' },
    { path: 'src/a.ts', before: 'x', after: 'y' },
  ];
  expect(oldTests(files, ['src/**/*.test.ts'])).toEqual([
    { path: 'src/a.test.ts', source: 'a' },
    { path: 'src/b.test.ts', source: 'b' },
    { path: 'src/d.test.ts', source: 'd' },
    { path: 'src/__snapshots__/a.test.ts.snap', source: 's' },
  ]);
});

it('runs a test when only its snapshot was changed, and each test once', () => {
  const paths = [
    'src/__snapshots__/a.test.ts.snap',
    'src/a.test.ts',
    '__snapshots__/b.test.ts.snap',
  ];
  expect(testsToRun(paths.map((path) => ({ path, source: '' })))).toEqual([
    'src/a.test.ts',
    'b.test.ts',
  ]);
});

const REPORT = {
  testResults: [
    {
      name: '/tmp/x/src/a.test.ts',
      assertionResults: [
        { fullName: 'adds', status: 'passed', failureMessages: [] },
        {
          fullName: 'rounds down',
          status: 'failed',
          failureMessages: ["AssertionError: expected '13s' to be '12s'\n    at a.test.ts:3"],
        },
        { fullName: 'later', status: 'skipped' },
        { fullName: 'odd', status: 'failed', failureMessages: null },
      ],
    },
    {
      name: '/tmp/x/src/b.test.ts',
      message: "Cannot find module './b.js'\nmore",
      assertionResults: [],
    },
  ],
};
const PATHS = ['src/a.test.ts', 'src/b.test.ts', 'src/gone.test.ts'];

it('reads which old tests fail, and which files can not run', () => {
  expect(readReport(REPORT, '/tmp/x', PATHS)).toEqual({
    passed: 1,
    failed: [
      {
        path: 'src/a.test.ts',
        test: 'rounds down',
        reason: "AssertionError: expected '13s' to be '12s'",
      },
      { path: 'src/a.test.ts', test: 'odd', reason: '' },
    ],
    broken: [
      { path: 'src/b.test.ts', reason: "Cannot find module './b.js'" },
      { path: 'src/gone.test.ts', reason: 'The test runner did not run this file.' },
    ],
  });
});

it('says what to look at', () => {
  const text = describeOldTests(readReport(REPORT, '/tmp/x', PATHS));
  expect(text).toContain("1 pass, 2 fail, 2 files can't run");
  expect(text).toContain("src/a.test.ts: rounds down\n    AssertionError: expected '13s'");
  expect(text).toContain("src/b.test.ts can't run\n    Cannot find module");
});

it('is brief when nothing fails', () => {
  expect(describeOldTests({ passed: 4, failed: [], broken: [] })).toBe(
    'The old versions of the changed tests still pass (4).',
  );
});
