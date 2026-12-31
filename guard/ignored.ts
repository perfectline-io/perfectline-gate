// Files of the repo that a .gitignore hides. Biome and Prettier skip them, although git keeps them.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Git, gitIn } from './git.ts';
import type { Finding } from './types.ts';

const IGNORE_FILE = /(?:^|\/)\.gitignore$/;

/**
 * Names, `*` within a name, `**` as a whole folder, `/` and a leading `!`. Git and Biome read these
 * alike. They differ on `{a,b}`, `[!a]`, a tab at the end and more, so any other line is a person's
 * to judge: a list of what is risky would never be complete.
 */
const NAME = String.raw`(?:\*\*|(?:[\w.@~+-]|\*(?!\*))+)`;
const PLAIN = new RegExp(String.raw`^!?/?(?:${NAME}/)*${NAME}/?\r?$`);

const isUnclear = (line: string) => !PLAIN.test(line);

interface IgnoreFile {
  path: string;
  /** Without comments and empty lines. */
  lines: string[];
}

/** Biome follows a symbolic link and git doesn't, so a link counts as one unclear line with a `!`. */
function linesOf(text: string, isLink: boolean): string[] {
  return isLink
    ? [`a link! It goes to ${text}`]
    : text.split('\n').filter((line) => !/^(?:#|\r?$)/.test(line));
}

function ignoreFiles(git: Git, commit: string): IgnoreFile[] {
  return git('ls-tree', '-r', '-z', '--full-tree', commit)
    .split('\0')
    .map((entry) => ({
      path: entry.slice(entry.indexOf('\t') + 1),
      mode: entry.split(' ', 1)[0],
      blob: entry.split('\t', 1)[0]?.split(' ')[2] ?? '',
    }))
    .filter(({ path }) => IGNORE_FILE.test(path))
    .map(({ path, mode, blob }) => ({
      path,
      lines: linesOf(git('cat-file', 'blob', blob), mode === '120000'),
    }));
}

/** Files that a .gitignore names and git keeps all the same. */
function hiddenIn(git: Git, commit: string, files: IgnoreFile[]): string[] {
  if (files.length === 0) {
    return [];
  }
  // Git answers from an index of its own, beside a folder that holds these lists and nothing else.
  const folder = mkdtempSync(join(tmpdir(), 'gate-ignored-'));
  try {
    const tree = join(folder, 'tree');
    for (const { path, lines } of files) {
      mkdirSync(dirname(join(tree, path)), { recursive: true });
      writeFileSync(join(tree, path), lines.join('\n'));
    }
    const apart = gitIn(tree, {
      GIT_DIR: git('rev-parse', '--absolute-git-dir').trim(),
      GIT_WORK_TREE: tree,
      GIT_INDEX_FILE: join(folder, 'index'),
    });
    // With this setting git would start a program that watches the folder.
    const run: Git = (...args) => apart('-c', 'core.fsmonitor=false', ...args);
    run('read-tree', commit);
    const list = run('ls-files', '-z', '-c', '-i', '--exclude-per-directory=.gitignore');
    return list.split('\0').filter(Boolean);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The lines that came, and whether all the others are still there in the same order. */
function additions(before: string[], after: string[]): { added: string[]; onlyAdded: boolean } {
  let at = 0;
  const added = after.filter((line) => {
    const isOld = line === before[at];
    at += isOld ? 1 : 0;
    return !isOld;
  });
  return { added, onlyAdded: at === before.length };
}

/**
 * Changes to a .gitignore that git can't answer for. Beside a line that isn't plain, a plain one may
 * still come. But when a line goes or moves, the unclear one may hide what a `!` line showed; and
 * when the unclear one has a `!`, it may be all that git thinks keeps a file from a new line.
 */
function compareLines(before: IgnoreFile[], after: IgnoreFile[]): Finding[] {
  const all = [...before, ...after];
  const unclear = all.flatMap(({ lines }) => lines.filter(isUnclear));
  const mayShow = unclear.some((line) => line.includes('!'));
  return [...new Set(all.map(({ path }) => path))].flatMap((path) => {
    const [old, now] = [before, after].map((files) => files.find((file) => file.path === path));
    const { added, onlyAdded } = additions(old?.lines ?? [], now?.lines ?? []);
    const isChanged = added.length > 0 || !onlyAdded;
    const line =
      added.find(isUnclear) ?? (isChanged && (mayShow || !onlyAdded) ? unclear[0] : undefined);
    return line === undefined
      ? []
      : [
          {
            rule: 'gate-changed',
            path,
            message: `Git and the linter may read this differently, so what the change hides, now or later, is a person's to judge: ${line}`,
          },
        ];
  });
}

/** Looks at the whole repo, not at the change: an old line can hide a file that is added now. */
export function compareHidden(git: Git, from: string, head: string): Finding[] {
  const [before, after] = [ignoreFiles(git, from), ignoreFiles(git, head)];
  const isSame = JSON.stringify(before) === JSON.stringify(after);
  // What git takes for hidden by an unclear line may not have been, until a new line names it too.
  const sure = before.map((file) => ({ ...file, lines: file.lines.filter((l) => !isUnclear(l)) }));
  const known = new Set(hiddenIn(git, from, isSame ? before : sure));
  return [
    ...hiddenIn(git, head, after)
      .filter((path) => !known.has(path))
      .map((path) => ({
        rule: 'rule-weakened' as const,
        path,
        message: 'A .gitignore names this file, so the linter skips it, although git keeps it.',
      })),
    ...compareLines(before, after),
  ];
}
