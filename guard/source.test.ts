import { expect, it } from 'vitest';
import { endOfBrackets, mask } from './source.ts';
import { readTests } from './tests.ts';

const words = (text: string) => text.replace(/\s+/g, ' ').trim();

it.each([
  ['a line comment', 'a; // b', 'a;', '// b'],
  ['a block comment', 'a /* b\n */ c', 'a c', '/* b */'],
  ['a comment that never ends', 'a /* b', 'a', '/* b'],
  ['a slash in a string', `f('// no')`, `f(' ')`, ''],
  ['an escaped quote', `f('it\\'s') // x`, `f(' ')`, '// x'],
  ['a string cut off by the line', `<p>Don't</p>\n// x`, `<p>Don' `, '// x'],
  ['a template', '`// $'.concat('{a + `$', '{b}`} no` // x'), '` a + ` b `', '// x'],
  ['braces in a template', '`$'.concat('{{ a: 1 }.a}` // x'), '` { a: 1 }.a', '// x'],
  ['an escape in a template', '`\\`// no` // x', '`', '// x'],
  ['a template that never ends', '`// no', '`', ''],
  ['a regex', 'f(/[/"]\\/"/g) // x', 'f( g)', '// x'],
  ['a regex after a keyword', `return /'/ // x`, 'return', '// x'],
  ['a regex in a loop', `for (const a of /'/g[f](b)) // x`, 'for (const a of g[f](b))', '// x'],
  ['a division by a name like a keyword', 'a = of / 2 // x', 'a = of / 2', '// x'],
  ['a division', 'a / b // x', 'a / b', '// x'],
  ['a slash without a partner', 'f(/ b', 'f(/ b', ''],
])('separates code and comments: %s', (_name, source, code, comments) => {
  const masked = mask(source);
  expect(masked.code).toHaveLength(source.length);
  expect(masked.comments).toHaveLength(source.length);
  expect(words(masked.comments)).toBe(comments);
  expect(words(masked.code).replace(/`$/, '').trim()).toBe(code.replace(/`$/, '').trim());
});

it('finds the closing bracket, or the end', () => {
  expect(endOfBrackets('f(a[1], {b}) c', 1)).toBe(12);
  expect(endOfBrackets('f(a', 1)).toBe(3);
});

const checks = (fixed: number) => ({
  assertions: fixed,
  weak: 0,
  partial: 0,
  digits: [],
  fixed,
  computed: 0,
});

it('reads titles behind each, and leaves other calls alone', () => {
  const { cases } = readTests(`
    test.each([[1, 'a']])('row %i', (n) => { expect(n).toBe(1); });
    test.each\`a | b\`('table', () => { expect(1).toBe(1); expect.soft(2).toBe(2); });
    test.use({ x: 1 });
    test.each([1]);
    test(name(1, 2), () => {});
    regex.test('no');
  `);
  expect(cases).toEqual([
    { title: "'row %i'", rows: 1, checks: checks(1), escapes: 0, skips: 0 },
    { title: "'table'", rows: 0, checks: checks(2), escapes: 0, skips: 0 },
    { title: 'name(1, 2)', rows: 1, checks: checks(0), escapes: 0, skips: 0 },
  ]);
});

it.each([
  ['a list', 'test.each([[1, [2]], f(3, 4), 5,])', 3],
  ['an empty list', 'test.each([])', 0],
  ['an empty list by name', 'const rows = [];\ntest.each(rows)', 0],
  ['an empty list that grows', 'test.each([].concat(more))', 1],
  ['a table with only a header', 'test.each`\n a | b\n`', 0],
  ['a list by name', 'const rows: Row[] = [1, 2];\ntest.each(rows)', 2],
  ['a list from elsewhere', 'test.each(imported)', 1],
  ['a list made by a call', 'test.each([1, 2].map(f))', 2],
  ['a template table', 'test.each`\n a | b\n 1 | 2\n 3 | 4\n`', 2],
])('counts the rows of %s', (_name, source, rows) => {
  expect(readTests(`${source}('x', () => {});`).cases[0]?.rows).toBe(rows);
});
