// How much the assertions of a test demand, and whether they demand less than before.

import { endOfBrackets } from './source.ts';

export interface Checks {
  assertions: number;
  /** Pass for nearly any value, such as `toBeDefined()`. */
  weak: number;
  /** Look at a part of the value only, such as `toMatchObject` or a bare `toThrow()`. */
  partial: number;
  /** The digits that each `toBeCloseTo` compares. */
  digits: number[];
  /** Expected values that are written down in the test. */
  fixed: number;
  /** Expected values that the project's own code works out. */
  computed: number;
}

const ASSERTION =
  /(?<![\w$.])(?:expect(?:\.(?:soft|poll|element))?|assert(?:\.\w+)*|expectTypeOf|assertType)\s*[(<]/g;
const WEAK =
  /\.(?:toBeDefined|toBeTruthy|toBeFalsy|toBeInstanceOf|toBeTypeOf|not\s*\.\s*(?:toThrow|toBeNull|toBeUndefined))\s*\(|(?<![\w$.])expect\.(?:anything|any)\s*\(/g;
const PARTIAL =
  /\.(?:toMatchObject|toContain|toContainEqual|toMatch|toHaveProperty|toBeGreaterThan|toBeGreaterThanOrEqual|toBeLessThan|toBeLessThanOrEqual|toHaveBeenCalled|toBeCalled|toHaveReturned|toSatisfy|objectContaining|arrayContaining|stringContaining|stringMatching)\s*\(|(?<!\bnot\s*)\.(?:toThrow|toThrowError)\s*\(\s*(?:Error\s*)?\)/g;
const CLOSE_TO = /\.toBeCloseTo\s*(?=\()/g;
const EXACT =
  /\.(?:toBe|toEqual|toStrictEqual|toBeCloseTo|toHaveLength|toHaveBeenCalledWith|toHaveBeenCalledTimes)\s*(?=\()/g;

const IMPORT = /\bimport\s+([^;'"]*?)\s*\bfrom\s*['"]([^'"]*)['"]/g;
const MOCK =
  /(?<![\w$.])(?:vi|jest|mock)\s*\.\s*(?:mock|doMock|module|unstable_mockModule)\s*\(\s*(?:import\s*\(\s*)?['"]([^'"]*)['"]/g;
const OF_PROJECT = /^(?:\.{1,2}\/|[@~]\/|#)/;

export function count(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

/** Matches in the source as written, without those inside comments and strings. */
function inCode(source: string, code: string, pattern: RegExp): RegExpExecArray[] {
  return [...source.matchAll(pattern)].filter(({ index }) => /\S/.test(code.charAt(index)));
}

/** `a as b` is known as `b`. */
function lastWord(part: string): string {
  return part.split(/\s+/).at(-1) ?? part;
}

/** What a file imports from the project itself: `name`, and `name.` for a whole module. */
export function importedNames(source: string, code: string): string[] {
  return inCode(source, code, IMPORT)
    .filter((match) => OF_PROJECT.test(match[2] ?? ''))
    .flatMap((match) => (match[1] ?? '').split(/[{},]/))
    .map((part) => part.trim())
    .filter((part) => part !== '' && !/^type\b/.test(part))
    .map((part) => (part.startsWith('*') ? `${lastWord(part)}.` : lastWord(part)));
}

/** The modules of the project that a test file replaces by a stand-in. */
export function mocksOf(source: string, code: string): string[] {
  return inCode(source, code, MOCK)
    .map((match) => match[1] ?? '')
    .filter((name) => OF_PROJECT.test(name));
}

/** The arguments of every call that the pattern finds, without the brackets. */
function argumentsOf(code: string, pattern: RegExp): string[] {
  return [...code.matchAll(pattern)].map((match) => {
    const open = match.index + match[0].length;
    return code.slice(open + 1, endOfBrackets(code, open) - 1);
  });
}

function calls(code: string, names: string[]): boolean {
  return [...code.matchAll(/(?<![\w$.]|\bnew\s+)([\w$]+)(\s*\.\s*[\w$]+)?\s*\(/g)].some((match) =>
    names.includes(match[2] === undefined ? (match[1] ?? '') : `${match[1]}.`),
  );
}

export function readChecks(body: string, names: string[]): Checks {
  const expected = argumentsOf(body, EXACT).filter((text) => text.trim() !== '');
  const computed = expected.filter((text) => calls(text, names)).length;
  return {
    assertions: count(body, ASSERTION),
    weak: count(body, WEAK),
    partial: count(body, PARTIAL),
    // Vitest and Jest compare two digits when none are given.
    digits: argumentsOf(body, CLOSE_TO).map((text) =>
      Number(/,\s*(\d+)\s*,?\s*$/.exec(text)?.[1] ?? 2),
    ),
    fixed: expected.length - computed,
    computed,
  };
}

function firm({ assertions, weak, partial }: Checks): number {
  return assertions - weak - partial;
}

/** What several tests check together, each as often as it runs. */
export function total(parts: { checks: Checks; times: number }[]): Checks {
  const sum = (key: Exclude<keyof Checks, 'digits'>) =>
    parts.reduce((all, { checks, times }) => all + checks[key] * times, 0);
  return {
    assertions: sum('assertions'),
    weak: sum('weak'),
    partial: sum('partial'),
    digits: parts.flatMap(({ checks }) => checks.digits),
    fixed: sum('fixed'),
    computed: sum('computed'),
  };
}

/** Whether a comparison of numbers got less close. With new ones added, the closest are compared. */
function furtherOff(before: number[], after: number[]): boolean {
  const inOrder = (digits: number[]) =>
    before.length === after.length ? digits : digits.toSorted((a, b) => b - a);
  const now = inOrder(after);
  return (
    after.length >= before.length && inOrder(before).some((digits, at) => (now[at] ?? 0) < digits)
  );
}

/** Why the second demands less than the first, to follow the name of the test. */
export function looser(before: Checks, after: Checks): string | undefined {
  if (after.assertions < before.assertions) {
    return `checks less: ${after.assertions} assertions, it had ${before.assertions}.`;
  }
  if (after.weak > before.weak && after.assertions - after.weak < before.assertions - before.weak) {
    return 'now has an assertion that passes for nearly any value.';
  }
  return vaguer(before, after);
}

/** The same, without counting the assertions. */
export function vaguer(before: Checks, after: Checks): string | undefined {
  if (after.partial > before.partial && firm(after) < firm(before)) {
    return 'now checks only a part of a value that it checked whole.';
  }
  if (furtherOff(before.digits, after.digits)) {
    return 'now lets a number be further off.';
  }
  if (after.computed > before.computed && after.fixed < before.fixed) {
    return "now takes an expected value from the project's own code. It was written down before.";
  }
  return undefined;
}
