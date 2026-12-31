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
/.yarn/*
!/.yarn/releases
*~
node_modules/@scope/pkg-1.2+x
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
  ['a pattern', { '.gitignore': 'src/b*\n' }, ['src/b [x].ts']],
  ['a folder', { '.gitignore': 'web/\n' }, ['web/c.ts']],
  ['a .gitignore further down', { 'src/.gitignore': '/a.ts\n' }, ['src/a.ts']],
  ['one in a folder with a tab', { 'a\tb/.gitignore': 'c.ts\n', 'a\tb/c.ts': '' }, ['a\tb/c.ts']],
  [
    'one in a folder called index',
    { 'index/.gitignore': 'c.ts\n', 'index/c.ts': '' },
    ['index/c.ts'],
  ],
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

it.each([
  ...['x/{a,b}.ts', 'x.ts\t', 'x\\a.ts', 'x[^d-c]', 'x[a', 'x//a.ts', 'é.ts'],
  ...['x[!y]a.ts', 'x[^0-9]a.ts', '*.py[cod]', 'x?.ts', 'x**.ts', 'a b.ts', 'x.ts ', ' x.ts'],
  ...['x,y', 'x#', '\ufeffx', '!', '!!x', '/', 'x\ry'],
])('asks about the new line %j, which is not plain', (line) => {
  const asked = commit({ '.gitignore': `dist/\nsrc/old.ts\n${line}\n` });
  expect(found(base, asked)).toEqual(['gate-changed .gitignore']);
});

// Git doesn't see that Biome hides web/c.ts by the line with {c,d}.
const UNCLEAR = 'dist/\nsrc/old.ts\nweb/{c,d}.ts\n';
it.each([
  ['a ! line goes', { '.gitignore': `${UNCLEAR}!web/c.ts\n` }, { '.gitignore': UNCLEAR }],
  [
    'a ! line moves up',
    { '.gitignore': `${UNCLEAR}!web/c.ts\n` },
    { '.gitignore': `!web/c.ts\n${UNCLEAR}` },
  ],
  [
    'a ! line goes further down',
    { '.gitignore': UNCLEAR, 'web/.gitignore': '!c.ts\n' },
    { 'web/.gitignore': 'logs/\n' },
  ],
  [
    'a .gitignore with a ! line goes',
    { '.gitignore': UNCLEAR, 'web/.gitignore': '!c.ts\n' },
    { 'web/.gitignore': null },
  ],
  [
    'a line comes after a ! line that is not plain',
    { '.gitignore': 'dist/\nsrc/old.ts\n!web/[c].ts\n' },
    { '.gitignore': 'dist/\nsrc/old.ts\n!web/[c].ts\nlogs/\n' },
  ],
])('asks when, beside a line that is not plain, %s', (_name, before, after) => {
  const from = commit(before);
  expect(found(from, commit(after)).some((finding) => finding.startsWith('gate-changed'))).toBe(
    true,
  );
});

it('finds a file that git took for hidden already by a line that is not plain', () => {
  const from = commit({ '.gitignore': 'web/[[:alpha:]].ts\n' });
  const to = commit({ '.gitignore': 'web/[[:alpha:]].ts\nweb/c.ts\n' });
  expect(found(from, to)).toEqual(['rule-weakened web/c.ts']);
});

it('lets plain lines come beside a line that is not plain', () => {
  const from = commit({ '.gitignore': UNCLEAR });
  const to = commit({ '.gitignore': `# tools\nbuild/\n${UNCLEAR}\n!.env.example\n` });
  expect(found(from, to)).toEqual([]);
  expect(found(to, commit({ 'src/new.ts': 'f(6);' }))).toEqual([]);
});

it('asks about a .gitignore that is a link, because Biome follows it and git does not', () => {
  writeFileSync(join(folder, 'list.txt'), 'c.ts\n');
  symlinkSync('../list.txt', join(folder, 'web/.gitignore'));
  const linked = commit({});
  expect(found(base, linked)).toEqual(['gate-changed web/.gitignore']);
  expect(found(linked, commit({ 'src/a.ts': 'g(1);' }))).toEqual([]);
  // The list behind the link may be what hides a file, or what shows it.
  const more = commit({ 'src/.gitignore': 'logs/\n' });
  expect(found(linked, more)).toEqual(['gate-changed src/.gitignore']);
});

it('says nothing about a file that a line that is not plain hid before', () => {
  const from = commit({ '.gitignore': 'web/[c].ts\n' });
  expect(found(from, commit({ 'src/a.ts': 'g(1);' }))).toEqual([]);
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
  // The guard reads `head` last, so an index that equals it would hide that the guard wrote to it.
  writeFileSync(join(folder, 'src/a.ts'), 'staged(1);');
  git('add', '--force', 'src/a.ts');
  const state = () => [
    git('ls-files', '-v', '--stage'),
    git('status', '--porcelain'),
    readdirSync(join(folder, '.git')),
    readdirSync(temp),
  ];
  const before = state();
  git('config', 'core.splitIndex', 'true');
  git('config', 'core.fsmonitor', join(folder, '.git/monitor'));
  // As git sets it for a submodule. The guard must not read the lists that lie there.
  git('config', 'core.worktree', folder);
  try {
    expect(found(base, head)).toEqual(['rule-weakened src/a.ts']);
  } finally {
    git('config', '--unset', 'core.splitIndex');
    git('config', '--unset', 'core.fsmonitor');
    git('config', '--unset', 'core.worktree');
    vi.unstubAllEnvs();
  }
  expect(state()).toEqual(before);
});
