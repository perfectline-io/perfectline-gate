// Reads the calls that make a test: `test.each(rows)('title', …)`.

import { endOfBrackets } from './source.ts';

/** These take arguments of their own first: `test.each(rows)('title', …)`. */
const FACTORIES = new Set(['each', 'for', 'skipIf', 'runIf', 'todoIf', 'if']);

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

/** Whether a list that starts out empty gets its items later. */
function filledLater(code: string, name: string): boolean {
  return new RegExp(`(?<![\\w$.])${name}\\s*(?:\\.\\s*(?:push|unshift|splice)\\b|\\[|=[^=>])`).test(
    code.replace(new RegExp(`\\b(?:const|let|var)\\s+${name}\\b[^=;]*=`), ''),
  );
}

/** The rows of `each([…])`, of a list named elsewhere in the file, or of a template table. */
export function rowsOfTable(source: string, code: string, at: number): number {
  if (code[at] === '`') {
    const lines = source.slice(at + 1, source.indexOf('`', at + 1)).split('\n');
    return Math.max(0, lines.filter((line) => line.trim() !== '').length - 1);
  }
  const start = at + 1 + code.slice(at + 1).search(/\S/);
  if (code[start] === '[') {
    // `[].concat(rows)` has rows that can't be counted here.
    const isWhole = /^\s*(?:as\s+const\s*)?,?\s*\)/.test(code.slice(endOfBrackets(code, start)));
    return Math.max(isWhole ? 0 : 1, itemsOfList(code, start));
  }
  const name = /^[\w$]+/.exec(code.slice(start))?.[0]?.replaceAll('$', '\\$');
  const list = name && new RegExp(`\\b(?:const|let|var)\\s+${name}\\b[^=;]*=\\s*\\[`).exec(code);
  if (!list) {
    return 1;
  }
  const open = list.index + list[0].length - 1;
  const isWhole = /^\s*(?:as\s+const\s*)?(?:;|\n|$)/.test(code.slice(endOfBrackets(code, open)));
  return Math.max(isWhole && !filledLater(code, name) ? 0 : 1, itemsOfList(code, open));
}

/** Where the brackets with the title open, past the arguments of `each` and the like. */
export function openingOfCall(
  source: string,
  code: string,
  at: number,
  modifiers: string[],
): number {
  if (!FACTORIES.has(modifiers.at(-1) ?? '')) {
    return at;
  }
  const end = code[at] === '`' ? source.indexOf('`', at + 1) + 1 : endOfBrackets(code, at);
  const next = code.slice(end).search(/\S/);
  return next === -1 ? code.length : end + next;
}

/** The first argument as written, with its spaces evened out. */
export function titleAt(source: string, code: string, open: number, end: number): string {
  let at = open + 1;
  while (at < end - 1 && code[at] !== ',') {
    at = '([{'.includes(code.charAt(at)) ? endOfBrackets(code, at) : at + 1;
  }
  return source
    .slice(open + 1, at)
    .trim()
    .replace(/\s+/g, ' ');
}
