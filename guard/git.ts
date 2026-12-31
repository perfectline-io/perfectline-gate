// Reads a change from git objects. Nothing of the change is checked out or run.

import { execFileSync } from 'node:child_process';
import type { ChangedFile } from './types.ts';

export type Git = (...args: string[]) => string;

export function gitIn(folder: string, variables: Record<string, string> = {}): Git {
  return (...args) =>
    execFileSync('git', args, {
      cwd: folder,
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
      env: { ...process.env, ...variables },
    });
}

interface Entry {
  path: string;
  previousPath?: string;
  added: boolean;
  deleted: boolean;
}

/** `git diff --name-status -z`: a status, then one path, or two for a rename. */
export function parseNameStatus(output: string): Entry[] {
  const fields = output.split('\0');
  const entries: Entry[] = [];
  let at = 0;
  while (at < fields.length - 1) {
    const status = fields[at] ?? '';
    const path = fields[at + 1] ?? '';
    if (/^R/.test(status)) {
      entries.push({
        path: fields[at + 2] ?? '',
        previousPath: path,
        added: false,
        deleted: false,
      });
      at += 3;
    } else {
      entries.push({ path, added: status === 'A', deleted: status === 'D' });
      at += 2;
    }
  }
  return entries;
}

/** What `head` changed since it left `base`. */
export function changedFiles(git: Git, base: string, head: string): ChangedFile[] {
  const from = git('merge-base', base, head).trim();
  const output = git('diff', '--name-status', '-z', '--find-renames', '--no-ext-diff', from, head);
  return parseNameStatus(output).map(({ path, previousPath, added, deleted }) => ({
    path,
    ...(previousPath === undefined ? {} : { previousPath }),
    before: added ? null : read(git, from, previousPath ?? path),
    after: deleted ? null : read(git, head, path),
  }));
}

/** A file as it was in a commit, or nothing when it wasn't there. */
export function read(git: Git, commit: string, path: string): string {
  const [entry] = git('ls-tree', '-z', commit, '--', `:(literal)${path}`).split('\0');
  // A submodule has no contents here.
  return entry?.includes(' blob ') ? git('cat-file', 'blob', `${commit}:${path}`) : '';
}
