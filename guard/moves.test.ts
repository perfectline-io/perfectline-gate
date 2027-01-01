// Tests that move, become tables, or skip themselves.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compare } from './compare.ts';
import { parseSettings } from './settings.ts';
import type { ChangedFile } from './types.ts';

// Without the list of this repo: a copy of the guard may protect more files.
const settings = JSON.parse(readFileSync('guard.config.json', 'utf8'));
const config = parseSettings(JSON.stringify({ ...settings, protected: [] }));
const rulesOf = (...files: ChangedFile[]) => compare(files, config).map(({ rule }) => rule);

describe('skipped tests in a new file', () => {
  const kept = `it('adds', () => { expect(add(1, 2)).toBe(3); });\n`;
  const moved = `it('subtracts', () => { expect(sub(3, 1)).toBe(2); });\n`;

  it('are found when the test ran before, somewhere else', () => {
    const files: ChangedFile[] = [
      { path: 'src/a.test.ts', before: kept + moved, after: kept },
      { path: 'src/b.test.ts', before: null, after: moved.replace('it(', 'it.skip(') },
    ];
    expect(rulesOf(...files)).toEqual(['test-skipped']);
  });

  it('are fine when they are new, such as tests that need a database', () => {
    const after = `const d = url ? describe : describe.skip;\nd('db', () => { ${kept} });`;
    expect(rulesOf({ path: 'src/db.test.ts', before: null, after })).toEqual([]);
  });
});

describe('tables and places', () => {
  const single = (n: number) => `it('case ${n}', () => { expect(f(${n})).toBe(${n}); });\n`;
  const table = (rows: string) =>
    `it.each([${rows}])('case %i', (n) => { expect(f(n)).toBe(n); });\n`;
  const change = (before: string, after: string) =>
    rulesOf({ path: 'src/f.test.ts', before, after });

  it('sees a table that loses rows', () => {
    expect(change(table('1, 2, 3'), table('1'))).toEqual(['test-weaker']);
  });
  it('lets copies become a table with as many rows', () => {
    expect(change(single(1) + single(2) + single(3), table('1, 2, 3'))).toEqual([]);
    expect(change(single(1) + single(2) + single(3), table('1, 2'))).toContain('test-removed');
  });
  it('sees a test that moves to where nothing runs it', () => {
    const [before, after] = [single(1), single(1)];
    expect(
      rulesOf({ path: 'test/f.test.ts', previousPath: 'src/f.test.ts', before, after }),
    ).toEqual(['test-removed']);
  });
  it.each([
    ['returns early', 'if (process.env.CI) return; expect(f(1)).toBe(1);'],
    ['catches the failure', 'try { expect(f(1)).toBe(1); } catch {}'],
  ])('sees a test that %s', (_name, body) => {
    expect(change(single(1), `it('case 1', () => { ${body} });`)).toEqual(['test-weaker']);
  });
  it('takes files that look like tests when the config names none', () => {
    const file = { path: 'any/where.spec.ts', before: single(1), after: null };
    expect(compare([file], { ...config, tests: [] })).toHaveLength(1);
  });
});
