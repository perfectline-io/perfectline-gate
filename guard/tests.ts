// What a test file checks, and whether a change makes it check less.

import {
  type Checks,
  count,
  importedNames,
  looser,
  mocksOf,
  readChecks,
  total,
  vaguer,
} from './assertions.ts';
import { openingOfCall, rowsOfTable, titleAt } from './calls.ts';
import { isScript, testMatcher } from './paths.ts';
import { skippedGroups, skipsIn } from './skips.ts';
import { endOfBrackets, mask } from './source.ts';
import type { ChangedFile, Finding } from './types.ts';

interface TestCase {
  title: string;
  /** How often it runs: the rows of its table, or 1. */
  rows: number;
  checks: Checks;
  /** Ways for the test to pass without reaching an assertion, or in spite of one that fails. */
  escapes: number;
  /** Marks that skip it, single it out or let it fail, on itself or on a group around it. */
  skips: number;
}

interface TestFile {
  cases: TestCase[];
  skips: number;
  /** Modules of the project that are replaced by a stand-in. */
  mocks: string[];
}

const EMPTY: TestFile = { cases: [], skips: 0, mocks: [] };

const CALL = /(?<![\w$.])(?:test|it|xit|xtest|fit)((?:\.\w+)*)\s*(?=[(`])/g;
/** What may stand between `test` and its title. Anything else (`test.use`) isn't a test. */
const MODIFIERS = new Set(
  'skip only todo fixme fails failing concurrent sequential serial each for skipIf runIf todoIf if'.split(
    ' ',
  ),
);
const ESCAPE =
  /\breturn\b(?:[ \t]+(?:undefined|void[ \t]+0)\b)?[ \t]*(?=[;}\r\n]|$)|\bcatch\b|\bprocess\.env\b/g;

export function readTests(source: string): TestFile {
  const { code } = mask(source);
  const names = importedNames(source, code);
  const groups = skippedGroups(source, code);
  const cases: TestCase[] = [];
  for (const match of code.matchAll(CALL)) {
    const modifiers = (match[1] ?? '').split('.').filter(Boolean);
    const at = match.index + match[0].length;
    const open = openingOfCall(source, code, at, modifiers);
    if (code[open] !== '(' || !modifiers.every((name) => MODIFIERS.has(name))) {
      continue;
    }
    const end = endOfBrackets(code, open);
    const body = code.slice(open, end);
    cases.push({
      title: titleAt(source, code, open, end),
      rows: open === at ? 1 : rowsOfTable(source, code, at),
      checks: readChecks(body, names),
      escapes: count(body, ESCAPE),
      skips: groups
        .filter((group) => group.start < match.index && end <= group.end)
        .reduce((sum, group) => sum + group.skips, skipsIn(code.slice(match.index, end))),
    });
  }
  return {
    cases,
    skips: skipsIn(code),
    mocks: mocksOf(source, code),
  };
}

/** Takes the case with this title out of the list, if it is there. */
function takeByTitle(cases: TestCase[], title: string): TestCase | undefined {
  const index = cases.findIndex((candidate) => candidate.title === title);
  return index === -1 ? undefined : cases.splice(index, 1)[0];
}

function weaker(path: string, before: TestCase, after: TestCase): Finding | undefined {
  if (after.rows < before.rows) {
    return {
      rule: 'test-weaker',
      path,
      message: `The test ${before.title} runs for ${after.rows} rows of its table, it had ${before.rows}.`,
    };
  }
  const reason = looser(before.checks, after.checks);
  if (reason !== undefined) {
    return { rule: 'test-weaker', path, message: `The test ${before.title} ${reason}` };
  }
  if (after.escapes > before.escapes) {
    return {
      rule: 'test-weaker',
      path,
      message: `The test ${before.title} can now end early, or hide an assertion that fails.`,
    };
  }
  return after.skips > before.skips ? skipped(path) : undefined;
}

interface Compared {
  path: string;
  before: TestFile;
  after: TestFile;
  lost: TestCase[];
  gained: TestCase[];
  findings: Finding[];
}

function skipped(path: string): Finding {
  return {
    rule: 'test-skipped',
    path,
    message: 'A test is skipped, singled out, retried or expected to fail, and was not before.',
  };
}

function tellsOfSkip(findings: Finding[]): boolean {
  return findings.some(({ rule }) => rule === 'test-skipped');
}

function compareFile(file: ChangedFile, isTest: (path: string) => boolean): Compared {
  const oldPath = file.previousPath ?? file.path;
  const before = file.before !== null && isTest(oldPath) ? readTests(file.before) : EMPTY;
  const after = file.after !== null && isTest(file.path) ? readTests(file.after) : EMPTY;
  const findings: Finding[] = [];
  const gained = [...after.cases];
  const lost: TestCase[] = [];
  for (const old of before.cases) {
    const now = takeByTitle(gained, old.title);
    if (now === undefined) {
      lost.push(old);
      continue;
    }
    const finding = weaker(file.path, old, now);
    if (finding !== undefined) {
      findings.push(finding);
    }
  }
  // A new test may skip itself where it can't run: nothing that was checked is lost.
  if (before.cases.length > 0 && after.skips > before.skips && !tellsOfSkip(findings)) {
    findings.push(skipped(file.path));
  }
  return { path: file.path, before, after, lost, gained, findings };
}

/** Lost tests that turn up under the same title in another file only moved. */
function settleMoves(files: Compared[]): void {
  for (const file of files) {
    file.lost = file.lost.filter((old) => {
      for (const other of files) {
        const now = other === file ? undefined : takeByTitle(other.gained, old.title);
        if (now !== undefined) {
          const finding = weaker(other.path, old, now);
          if (finding !== undefined) {
            other.findings.push(finding);
          }
          const moreSkips = other.after.skips > file.before.skips;
          if (other.before.cases.length === 0 && moreSkips && !tellsOfSkip(other.findings)) {
            other.findings.push(skipped(other.path));
          }
          return false;
        }
      }
      return true;
    });
  }
}

function runs(cases: TestCase[]): number {
  return cases.reduce((sum, { rows }) => sum + rows, 0);
}

function strength(cases: TestCase[]): number {
  return cases.reduce((sum, { rows, checks }) => sum + rows * (checks.assertions - checks.weak), 0);
}

/** Tests that took the place of others, under new titles, and check them less closely. */
function lessCareful({ path, lost, gained, findings }: Compared): Finding[] {
  const [first] = lost;
  if (first === undefined) {
    return [];
  }
  const totals = [lost, gained].map((cases) =>
    total(cases.map(({ checks, rows }) => ({ checks, times: rows }))),
  ) as [Checks, Checks];
  const reason = vaguer(...totals);
  // One for one, so whatever they have more of is new. Among more tests it can be fair.
  const isRename = lost.length === gained.length && runs(lost) === runs(gained);
  const sum = (cases: TestCase[], key: 'escapes' | 'skips') =>
    cases.reduce((all, test) => all + test[key], 0);
  const grew = (key: 'escapes' | 'skips') => isRename && sum(gained, key) > sum(lost, key);
  if (reason !== undefined || grew('escapes')) {
    const what = reason ?? 'can now end early, or hide an assertion that fails.';
    return [
      { rule: 'test-weaker', path, message: `What replaces the test ${first.title} ${what}` },
    ];
  }
  return grew('skips') && !tellsOfSkip(findings) ? [skipped(path)] : [];
}

function removed(file: Compared): Finding[] {
  // As many new tests in the same file, checking no less: renamed, rewritten or made a table.
  const rewritten =
    runs(file.gained) >= runs(file.lost) && strength(file.gained) >= strength(file.lost);
  if (rewritten) {
    return lessCareful(file);
  }
  return file.lost.map((old) => ({
    rule: 'test-removed',
    path: file.path,
    message: `The test ${old.title} is gone.`,
  }));
}

/** With no code changed, a new stand-in can only take something out of the test. */
function mocked({ path, before, after }: Compared): Finding[] {
  const added = after.mocks.filter((name) => !before.mocks.includes(name));
  return before.cases.length === 0
    ? []
    : added.map((name) => ({
        rule: 'test-weaker',
        path,
        message: `The tests now use a stand-in for ${name}, and no code changed that would need it.`,
      }));
}

export function compareTests(files: ChangedFile[], globs: string[]): Finding[] {
  const isTest = testMatcher(globs);
  const compared = files
    .filter((file) => isTest(file.path) || isTest(file.previousPath ?? ''))
    .map((file) => compareFile(file, isTest));
  settleMoves(compared);
  const onlyTests = !files.some(({ path }) => isScript(path) && !isTest(path));
  return compared.flatMap((file) => [
    ...file.findings,
    ...(onlyTests ? mocked(file) : []),
    ...removed(file),
  ]);
}
