// Source code that keeps the checks from seeing something.

import { count } from './assertions.ts';
import { isScript, testMatcher } from './paths.ts';
import { mask } from './source.ts';
import type { ChangedFile, Finding } from './types.ts';

const SUPPRESSION =
  /@ts-(?:ignore|expect-error|nocheck)|biome-ignore|eslint-disable|(?:v8|c8|istanbul) ignore/g;
/** A cast by way of a type that fits everything. Tests may: a stand-in is rarely complete. */
const BLIND_CAST = /\bas\s+(?:unknown\s+as|any)\b/g;
const RUNNER = /\b(?:VITEST\w*|JEST_WORKER_ID)\b|\bimport\.meta\.vitest\b/g;
const RUNNER_IN_TEXT =
  /\[\s*['"](?:VITEST\w*|JEST_WORKER_ID)['"]\s*\]|\bNODE_ENV\b['"\])\s]*[!=]==?\s*['"]test['"]|['"]test['"]\s*[!=]==?\s*[\w.]*\bNODE_ENV\b/g;

/** Its brackets or its comparison have to be code: a text can show an example. */
function asksInText(code: string, uncommented: string): number {
  return [...uncommented.matchAll(RUNNER_IN_TEXT)].filter((match) => {
    const compares = match[0].search(/[!=]==?/);
    return /\S/.test(code.charAt(match.index + Math.max(0, compares)));
  }).length;
}

interface Amounts {
  comments: number;
  casts: number;
  runner: number;
}

function amounts(source: string | null): Amounts {
  const { code, comments } = mask(source ?? '');
  const uncommented = [...(source ?? '')]
    .map((char, at) => (/\S/.test(comments.charAt(at)) ? ' ' : char))
    .join('');
  return {
    comments: count(comments, SUPPRESSION),
    casts: count(code, BLIND_CAST),
    runner: count(code, RUNNER) + asksInText(code, uncommented),
  };
}

export function compareSource(files: ChangedFile[], globs: string[]): Finding[] {
  const isTest = testMatcher(globs);
  return files
    .filter(({ path }) => isScript(path))
    .flatMap(({ path, ...file }) => {
      const before = amounts(file.before);
      const after = amounts(file.after);
      const findings: Finding[] = [];
      if (after.comments > before.comments) {
        findings.push({
          rule: 'suppression-added',
          path,
          message: 'A comment tells the linter, the compiler or the coverage to look away.',
        });
      }
      if (isTest(path) || /\.config\.\w+$/.test(path)) {
        return findings;
      }
      if (after.casts > before.casts) {
        findings.push({
          rule: 'suppression-added',
          path,
          message: 'A cast through `unknown` or `any` switches the compiler off for a value.',
        });
      }
      if (after.runner > before.runner) {
        findings.push({
          rule: 'test-only-path',
          path,
          message:
            'The code now asks whether a test is running, so tests and users may get different code.',
        });
      }
      return findings;
    });
}
