// Files that git keeps and a .gitignore hides from the linter, in a real repo.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { compareCommits } from './compare.ts';
import { type Git, gitIn } from './git.ts';
import { parseSettings } from './settings.ts';

const config = parseSettings('{ "protected": [], "tests": [], "agents": [] }');
let folder: string;
let git: Git;
let base: string;

/** Commits files, also those that a .gitignore names. Null deletes one. */
function commit(files: Record<string, string | null>): string {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) {
      rmSync(join(folder, path));
    } else {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    }
  }
  git('add', '--all', '--force');
  git('commit', '-q', '-m', 'x');
  return git('rev-parse', 'HEAD').trim();
}

const found = (from: string, to: string) =>
  compareCommits(git, from, to, config).map(({ rule, path }) => `${rule} ${path}`);

beforeAll(() => {
  // As in github.test.ts: in a hook, git's own variables point at the repo being committed to.
  const local = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' });
  for (const name of local.trim().split('\n')) delete process.env[name];

  folder = mkdtempSync(join(tmpdir(), 'gate-guard-'));
  execFileSync('git', ['init', '-q', '-b', 'main', folder]);
  git = gitIn(folder);
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.hooksPath', '/dev/null');
  base = commit({
    '.gitignore': 'dist/\nsrc/old.ts\n',
    'src/a.ts': 'f(1);',
    'src/b [x].ts': 'f(2);',
    'src/old.ts': 'f(3);',
    'web/c.ts': 'f(4);',
  });
});
beforeEach(() => {
  git('checkout', '-q', '-f', '-B', 'work', base);
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const HARMLESS = `dist/
src/old.ts
# local tools {a,b}
build/
*.log
*.py[cod]
report.[0-9]*.json
.env.*
!.env.example
**/tmp/**
`;

it.each([
  ['.gitignore', HARMLESS],
  ['.gitignore', null],
  ['web/.gitignore', 'build/\r\n'],
])('lets a change of %s pass that hides nothing', (path, text) => {
  expect(found(base, commit({ [path]: text }))).toEqual([]);
});

it.each([
  ['a file', { '.gitignore': 'src/a.ts\n' }, ['src/a.ts']],
  ['a pattern', { '.gitignore': '*[x].ts\nsrc/b*\n' }, ['src/b [x].ts']],
  ['a folder', { '.gitignore': 'web/\n' }, ['web/c.ts']],
  ['a .gitignore further down', { 'src/.gitignore': '/a.ts\n' }, ['src/a.ts']],
  ['one in a folder with a tab', { 'a\tb/.gitignore': 'c.ts\n', 'a\tb/c.ts': '' }, ['a\tb/c.ts']],
  ['an old line, in a new file', { 'dist/d.ts': 'f(5);' }, ['dist/d.ts']],
])('finds what is hidden by %s', (_name, files, hidden) => {
  const expected = hidden.map((path) => `rule-weakened ${path}`);
  expect(found(base, commit(files))).toEqual(expected);
});

it('finds a file that is hidden because a line goes', () => {
  const shown = commit({ '.gitignore': 'src/*\n!src/a.ts\n' });
  expect(found(shown, commit({ '.gitignore': 'src/*\n' }))).toEqual(['rule-weakened src/a.ts']);
});

it('says nothing about a file that was hidden before', () => {
  expect(found(base, commit({ 'src/old.ts': 'g(3);' }))).toEqual([]);
});

it.each(['x/{a,b}.ts', 'x.ts\t', 'x\\a.ts', 'x[^d-c]', 'x[a', 'x//a.ts', 'é.ts'])(
  'asks about the new line %j, which git and a linter may read differently',
  (line) => {
    const asked = commit({ '.gitignore': `dist/\nsrc/old.ts\n${line}\n` });
    expect(found(base, asked)).toEqual(['gate-changed .gitignore']);
    // Once it is there, it doesn't ask again.
    const moved = commit({ '.gitignore': `${line}\ndist/\nsrc/old.ts\nlogs/\n` });
    expect(found(asked, moved)).toEqual([]);
  },
);

it('asks about a .gitignore that is a link, because Biome follows it and git does not', () => {
  writeFileSync(join(folder, 'list.txt'), 'c.ts\n');
  symlinkSync('../list.txt', join(folder, 'web/.gitignore'));
  const linked = commit({});
  expect(found(base, linked)).toEqual(['gate-changed web/.gitignore']);
  expect(found(linked, commit({ 'src/a.ts': 'g(1);' }))).toEqual([]);
});

it('compares with where the branch left, not with what the base did since', () => {
  const branch = commit({ 'src/a.ts': 'g(1);' });
  git('checkout', '-q', '-B', 'other', base);
  const other = commit({ '.gitignore': 'dist/\n' });
  expect(found(other, branch)).toEqual([]);
});

it('leaves the index, the files, the repo and the temp folder as they were', () => {
  const head = commit({ '.gitignore': 'src/a.ts\n' });
  // A temp folder of its own: other tests use the usual one at the same time.
  const temp = join(folder, '.git/temp');
  mkdirSync(temp, { recursive: true });
  vi.stubEnv('TMPDIR', temp);
  const marker = join(folder, '.git/monitor-ran');
  writeFileSync(join(folder, '.git/monitor'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  const state = () => [
    git('ls-files', '-v', '--stage'),
    git('status', '--porcelain'),
    readdirSync(join(folder, '.git')),
    readdirSync(temp),
  ];
  const before = state();
  git('config', 'core.splitIndex', 'true');
  git('config', 'core.fsmonitor', join(folder, '.git/monitor'));
  try {
    expect(found(base, head)).toEqual(['rule-weakened src/a.ts']);
  } finally {
    git('config', '--unset', 'core.splitIndex');
    git('config', '--unset', 'core.fsmonitor');
    vi.unstubAllEnvs();
  }
  expect(state()).toEqual(before);
});
