// Tests that are skipped, singled out, retried or expected to fail.

import { count } from './assertions.ts';
import { openingOfCall } from './calls.ts';
import { endOfBrackets } from './source.ts';

const SKIPS = [
  /(?<![\w$.])(?:test|it|describe|suite)(?:\.\w+)*\.(?:skip|only|todo|fixme|fails|failing|skipIf|runIf|todoIf|if)\b/g,
  /(?<![\w$.])(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/g,
  /(?<![\w$.])(?:ctx|context|t)\.skip\s*\(/g,
  /\b(?:skip|only|todo|fails)\s*:\s*true\b/g,
  /\bretry\s*:\s*[1-9]/g,
];
const GROUP = /(?<![\w$.])(?:x|f)?(?:describe|suite)((?:\.\w+)*)\s*(?=[(`])/g;

export function skipsIn(code: string): number {
  return SKIPS.reduce((sum, pattern) => sum + count(code, pattern), 0);
}

interface Group {
  start: number;
  end: number;
  skips: number;
}

/** The `describe` blocks that skip, or single out, everything in them. */
export function skippedGroups(source: string, code: string): Group[] {
  return [...code.matchAll(GROUP)].flatMap((match) => {
    const modifiers = (match[1] ?? '').split('.').filter(Boolean);
    const open = openingOfCall(source, code, match.index + match[0].length, modifiers);
    // The call itself, up to its title: what is inside counts for its own tests.
    const skips = skipsIn(code.slice(match.index, open + 1));
    return skips > 0 ? [{ start: match.index, end: endOfBrackets(code, open), skips }] : [];
  });
}
