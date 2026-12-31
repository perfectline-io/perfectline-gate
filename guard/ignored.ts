// Files of the repo that a .gitignore hides. Biome and Prettier skip them, although git keeps them.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Git, gitIn } from './git.ts';
import type { ChangedFile, Finding } from './types.ts';

const IGNORE_FILE = /(?:^|\/)\.gitignore$/;

/**
 * What git and Biome are known to read alike. They differ on `{a,b}`, a tab at the end, `//` and
 * broken brackets, and git's answer below holds only where they agree.
 */
const PLAIN = /^!?(?:[\w .*?@+~#$%&=,:;'-]|\/(?!\/)|\[[!^]?(?:0-9|a-z|A-Z|\w)+\])*\r?$/;

/** New lines of a .gitignore for which git can't tell what a linter makes of them. */
export function compareIgnoreFile({ path, before, after }: ChangedFile): Finding[] {
  const known = new Set(before?.split('\n'));
  return (after ?? '')
    .split('\n')
    .filter((line) => !(known.has(line) || line.startsWith('#') || PLAIN.test(line)))
    .map((line) => ({
      rule: 'gate-changed',
      path,
      message: `Git and the linter may read this line differently: ${line}`,
    }));
}

export function isIgnoreFile(path: string): boolean {
  return IGNORE_FILE.test(path);
}

interface Hiding {
  /** Files that a .gitignore names and git keeps all the same. */
  hidden: string[];
  /** Each .gitignore that is a symbolic link. Biome follows it, git doesn't. */
  links: string[];
}

/** Asks git, with an index of its own in an empty folder: nothing is checked out. */
function hidingIn(git: Git, commit: string): Hiding {
  const entries = git('ls-tree', '-r', '-z', '--full-tree', commit)
    .split('\0')
    .map((entry) => ({
      isLink: entry.startsWith('120000 '),
      path: entry.slice(entry.indexOf('\t') + 1),
    }))
    .filter(({ path }) => isIgnoreFile(path));
  const links = entries.filter(({ isLink }) => isLink).map(({ path }) => path);
  if (entries.length === 0) {
    return { hidden: [], links };
  }
  const folder = mkdtempSync(join(tmpdir(), 'gate-ignored-'));
  try {
    const apart = gitIn(folder, {
      GIT_DIR: git('rev-parse', '--absolute-git-dir').trim(),
      GIT_WORK_TREE: folder,
      GIT_INDEX_FILE: join(folder, 'index'),
    });
    // Either setting would leave something behind in the repo or running on the machine.
    const run: Git = (...args) =>
      apart('-c', 'core.splitIndex=false', '-c', 'core.fsmonitor=false', ...args);
    run('read-tree', commit);
    // Marked so, git reads these from the index when they aren't in the folder.
    run('update-index', '--skip-worktree', '--', ...entries.map(({ path }) => path));
    const list = run('ls-files', '-z', '-c', '-i', '--exclude-per-directory=.gitignore');
    return { hidden: list.split('\0').filter(Boolean), links };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const news = (before: string[], after: string[]) => {
  const known = new Set(before);
  return after.filter((path) => !known.has(path));
};

/** Looks at the whole repo, not at the change: an old line can hide a file that is added now. */
export function compareHidden(git: Git, from: string, head: string): Finding[] {
  const [before, after] = [hidingIn(git, from), hidingIn(git, head)];
  return [
    ...news(before.hidden, after.hidden).map((path) => ({
      rule: 'rule-weakened' as const,
      path,
      message: 'A .gitignore names this file, so the linter skips it, although git keeps it.',
    })),
    ...news(before.links, after.links).map((path) => ({
      rule: 'gate-changed' as const,
      path,
      message: 'This is a link. The linter follows it to a list that git does not read.',
    })),
  ];
}
