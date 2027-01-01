// The finer points: weakenings that look like a fair trade, and fair trades that look weak.

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { compare } from './compare.ts';
import { parseSettings } from './settings.ts';
import type { ChangedFile } from './types.ts';

// Without the list of this repo: a copy of the guard may protect more files.
const settings = JSON.parse(readFileSync('guard.config.json', 'utf8'));
const config = parseSettings(JSON.stringify({ ...settings, protected: [] }));

const change = (path: string) => (before: string, after: string) => ({ path, before, after });
const inTest = change('src/a.test.ts');
const inCode = change('src/a.ts');
const floors = (lines: number) => `export default { test: { thresholds: { lines: ${lines} } } };`;
const inFloors = (before: number, after: number) =>
  change('vitest.config.ts')(floors(before), floors(after));
const inBiome = (before: object, after: object) =>
  change('biome.json')(JSON.stringify(before), JSON.stringify(after));
const rules = (more: object) => ({ linter: { rules: { preset: 'recommended', ...more } } });

const one = `it('a', () => { expect(f()).toBe(1); });\n`;
const two = `it('b', () => { expect(g()).toBe(2); });\n`;
const off = (test: string) => test.replace('it(', 'it.skip(');
const group = (name: string, test: string, skip = '') =>
  `describe${skip}('${name}', () => { ${test} });\n`;

const cases: [string, string[], ChangedFile][] = [
  [
    'a number may be further off, behind one more assertion',
    ['test-weaker'],
    inTest(
      `it('a', () => { expect(f()).toBeCloseTo(1, 5); });`,
      `it('a', () => { expect(f()).toBeCloseTo(1, 1); expect(2).toBeCloseTo(2); });`,
    ),
  ],
  [
    'one more number is compared, less closely',
    [],
    inTest(
      `it('a', () => { expect(f()).toBeCloseTo(1, 5); });`,
      `it('a', () => { expect(g()).toBeCloseTo(2); expect(f()).toBeCloseTo(1, 5); });`,
    ),
  ],
  ['a limit on uncovered lines becomes no floor', ['gate-changed'], inFloors(-1, 0)],
  ['a floor becomes a limit on uncovered lines', ['gate-changed'], inFloors(90, -500)],
  ['more lines may be uncovered', ['threshold-lowered'], inFloors(-5, -10)],
  ['fewer lines may be uncovered', [], inFloors(-10, -5)],
  [
    'a group of lint rules is switched off',
    ['rule-weakened'],
    inBiome(rules({}), rules({ security: 'off' })),
  ],
  [
    'a group of lint rules goes from errors to warnings',
    ['rule-weakened'],
    inBiome(rules({ style: 'error' }), rules({ style: 'warn' })),
  ],
  [
    'a group of lint rules is no longer switched on',
    ['gate-changed'],
    inBiome(rules({ nursery: 'error' }), rules({})),
  ],
  [
    'a group of lint rules is switched on',
    [],
    inBiome(rules({ style: 'off' }), rules({ style: 'error' })),
  ],
  [
    'large files are no longer linted',
    ['gate-changed'],
    inBiome({ files: { includes: ['**'] } }, { files: { includes: ['**'], maxSize: 1000 } }),
  ],
  [
    'a text shows how to ask for the test runner',
    [],
    inCode('', `export const example = \`process.env.NODE_ENV === 'test'\`;`),
  ],
  [
    'code asks for the test runner by a name in brackets',
    ['test-only-path'],
    inCode('', `export const fast = process.env['NODE_ENV'] === 'test';`),
  ],
  [
    'a suppression stands behind a division by a variable named of',
    ['suppression-added'],
    inCode('', `const half = of / 2; // @ts-ignore`),
  ],
  [
    'a test can end early with a value',
    ['test-weaker'],
    inTest(one, one.replace('expect', 'if (!ready()) return undefined; expect')),
  ],
  [
    'a test can end early without a semicolon',
    ['test-weaker'],
    inTest(one, one.replace('expect', 'if (!ready()) { return }\n expect')),
  ],
  [
    'a table loses its only row',
    ['test-weaker'],
    inTest(
      `it.each([1])('a', (n) => { expect(n).toBe(1); });`,
      `it.each([])('a', (n) => { expect(n).toBe(1); });`,
    ),
  ],
  [
    'a list is filled further down',
    [],
    inTest(
      `const rows = [1];\nit.each(rows)('a', (n) => { expect(n).toBe(1); });`,
      `const rows = [];\nrows.push(...load());\nit.each(rows)('a', (n) => { expect(n).toBe(1); });`,
    ),
  ],
  ['one test is skipped for another', ['test-skipped'], inTest(off(one) + two, one + off(two))],
  [
    'one group is skipped for another',
    ['test-skipped'],
    inTest(
      group('x', one, '.skip') + group('y', two),
      group('x', one) + group('y', two, '.skipIf(true)'),
    ),
  ],
  ['a skipped test runs again', [], inTest(off(one) + two, one + two)],
  [
    'a test gets another name and checks a part only',
    ['test-weaker'],
    inTest(
      `it('a', () => { expect(f()).toEqual({ x: 1, y: 2 }); });`,
      `it('works', () => { expect(f()).toMatchObject({ x: 1 }); });`,
    ),
  ],
  [
    'a test gets another name and can end early',
    ['test-weaker'],
    inTest(one, one.replace(`'a'`, `'works'`).replace('expect', 'if (!ready()) return; expect')),
  ],
  [
    'a test gets another name and is skipped for another',
    ['test-skipped'],
    inTest(off(one) + two, one + off(two).replace(`'b'`, `'works'`)),
  ],
  ['a test gets another name', [], inTest(one, one.replace(`'a'`, `'works'`))],
  [
    'two tests become a table, and a new one looks at a part',
    [],
    inTest(
      one + two,
      `it.each([[f, 1], [g, 2]])('is %s', (h, n) => { expect(h()).toBe(n); });
       it('c', () => { try { h(); } catch (e) { expect(e).toMatchObject({ code: 1 }); } });`,
    ),
  ],
];

it.each(cases)('%s', (_name, expected, file) => {
  expect(compare([file], config).map(({ rule }) => rule)).toEqual(expected);
});
