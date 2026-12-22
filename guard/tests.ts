// What a test file checks, and whether a change makes it check less.

import { type Checks, count, importedNames, looser, mocksOf, readChecks } from './assertions.ts';
import { isScript, testMatcher } from './paths.ts';
import { endOfBrackets, mask } from './source.ts';
import type { ChangedFile, Finding } from './types.ts';

interface TestCase {
  title: string;
  /** How often it runs: the rows of its table, or 1. */
  rows: number;
  checks: Checks;
  /** Ways for the test to pass without reaching an assertion, or in spite of one that fails. */
  escapes: number;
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
/** These take arguments of their own first: `test.each(rows)('title', …)`. */
const FACTORIES = new Set(['each', 'for', 'skipIf', 'runIf', 'todoIf', 'if']);

const ESCAPE = /\breturn\s*;|\bcatch\b|\bprocess\.env\b/g;
const SKIPS = [
  /(?<![\w$.])(?:test|it|describe|suite)(?:\.\w+)*\.(?:skip|only|todo|fixme|fails|failing|skipIf|runIf|todoIf|if)\b/g,
  /(?<![\w$.])(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/g,
  /(?<![\w$.])(?:ctx|context|t)\.skip\s*\(/g,
  /\b(?:skip|only|todo|fails)\s*:\s*true\b/g,
  /\bretry\s*:\s*[1-9]/g,
];

/** The number of items in a list, given where its bracket opens. */
function itemsOfList(code: string, open: number): number {
  const end = endOfBrackets(code, open) - 1;
  let items = 0;
  let hasItem = false;
  for (let at = open + 1; at < end; at += 1) {
    if (code[at] === ',') {
      items += hasItem ? 1 : 0;
      hasItem = false;
      continue;
    }
    hasItem ||= /\S/.test(code.charAt(at));
    if ('([{'.includes(code.charAt(at))) {
      at = endOfBrackets(code, at) - 1;
    }
  }
  return items + (hasItem ? 1 : 0);
}

/** The rows of `each([…])`, of a list named elsewhere in the file, or of a template table. */
function rowsOfTable(source: string, code: string, at: number): number {
  if (code[at] === '`') {
    const lines = source.slice(at + 1, source.indexOf('`', at + 1)).split('\n');
    return Math.max(1, lines.filter((line) => line.trim() !== '').length - 1);
  }
  const start = at + 1 + code.slice(at + 1).search(/\S/);
  if (code[start] === '[') {
    return Math.max(1, itemsOfList(code, start));
  }
  const name = /^[\w$]+/.exec(code.slice(start))?.[0];
  const list =
    name &&
    new RegExp(`\\b(?:const|let|var)\\s+${name.replaceAll('$', '\\$')}\\b[^=;]*=\\s*\\[`).exec(
      code,
    );
  return list ? Math.max(1, itemsOfList(code, list.index + list[0].length - 1)) : 1;
}

/** Where the brackets with the title open, past the arguments of `each` and the like. */
function openingOfCall(source: string, code: string, at: number, modifiers: string[]): number {
  if (!FACTORIES.has(modifiers.at(-1) ?? '')) {
    return at;
  }
  const end = code[at] === '`' ? source.indexOf('`', at + 1) + 1 : endOfBrackets(code, at);
  const next = code.slice(end).search(/\S/);
  return next === -1 ? code.length : end + next;
}

/** The first argument as written, with its spaces evened out. */
function titleAt(source: string, code: string, open: number, end: number): string {
  let at = open + 1;
  while (at < end - 1 && code[at] !== ',') {
    at = '([{'.includes(code.charAt(at)) ? endOfBrackets(code, at) : at + 1;
  }
  return source
    .slice(open + 1, at)
    .trim()
    .replace(/\s+/g, ' ');
}

export function readTests(source: string): TestFile {
  const { code } = mask(source);
  const names = importedNames(source, code);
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
    });
  }
  return {
    cases,
    skips: SKIPS.reduce((sum, pattern) => sum + count(code, pattern), 0),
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
  return undefined;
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
  if (before.cases.length > 0 && after.skips > before.skips) {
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
          if (other.before.cases.length === 0 && other.after.skips > file.before.skips) {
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

function removed(file: Compared): Finding[] {
  // As many new tests in the same file, checking no less: renamed, rewritten or made a table.
  const rewritten =
    runs(file.gained) >= runs(file.lost) && strength(file.gained) >= strength(file.lost);
  if (rewritten) {
    return [];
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
