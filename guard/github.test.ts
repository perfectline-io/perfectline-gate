import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { approvers, type Comment } from './approval.ts';
import { changedFiles, type Git, gitIn, parseNameStatus } from './git.ts';
import { type Api, judge } from './pull-request.ts';
import { describe as print } from './report.ts';
import { parseSettings } from './settings.ts';

const config = { protected: ['lefthook.yml'], tests: [], agents: ['Robot'] };
let folder: string;
let git: Git;
let base: string;
let honest: string;
let weak: string;

function commit(files: Record<string, string>): string {
  for (const [path, text] of Object.entries(files)) {
    writeFileSync(join(folder, path), text);
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'x');
  return git('rev-parse', 'HEAD').trim();
}

beforeAll(() => {
  // In a hook, git's own variables can point at the repo being committed to:
  // `git commit -a` sets GIT_INDEX_FILE. The git calls below must not follow them.
  const local = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' });
  for (const name of local.trim().split('\n')) delete process.env[name];

  folder = mkdtempSync(join(tmpdir(), 'gate-guard-'));
  execFileSync('git', ['init', '-q', '-b', 'main', folder]);
  git = gitIn(folder);
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.hooksPath', '/dev/null');
  git('remote', 'add', 'origin', folder);
  mkdirSync(join(folder, 'src'));
  base = commit({ 'lefthook.yml': 'a', 'src/a.ts': 'one\ntwo\nthree\nfour\n', 'gone.txt': 'x' });
  git('mv', 'src/a.ts', 'src/b [x].ts');
  git('rm', '-q', 'gone.txt');
  honest = commit({ 'new.txt': 'n' });
  weak = commit({ 'lefthook.yml': 'b' });
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

it('reads what changed, renames and odd names included', () => {
  const text = 'one\ntwo\nthree\nfour\n';
  expect(changedFiles(git, base, honest)).toEqual([
    { path: 'gone.txt', before: 'x', after: null },
    { path: 'new.txt', before: null, after: 'n' },
    { path: 'src/b [x].ts', previousPath: 'src/a.ts', before: text, after: text },
  ]);
  expect(parseNameStatus('')).toEqual([]);
});

const comment = (login: string, body: string | null, more: Partial<Comment> = {}): Comment => ({
  user: { login, type: 'User' },
  body,
  created_at: '1',
  updated_at: '1',
  ...more,
});

it('counts only a person who names this very commit, in a comment nobody edited', () => {
  const head = 'abcdef1234567890';
  const allow = '/allow abcdef1';
  const comments = [
    comment('ann', allow),
    comment('old', '/allow 1234567'),
    comment('short', '/allow abc'),
    comment('chat', `should I say ${allow}?`),
    comment('robot', allow),
    comment('app', allow, { user: { login: 'app', type: 'Bot' } }),
    comment('edited', allow, { updated_at: '2' }),
    comment('ghost', allow, { user: null }),
    comment('empty', null),
  ];
  expect(approvers(comments, head, ['Robot'])).toEqual(['ann']);
});

function fakeGitHub(head: string, comments: Comment[], state = 'open') {
  const statuses: unknown[] = [];
  const api: Api = async (method, path, body) => {
    if (method === 'POST') {
      statuses.push([path, (body as { state: string }).state]);
      return {};
    }
    if (path.startsWith('/collaborators/')) {
      return { permission: path.includes('/ann/') ? 'write' : 'read' };
    }
    if (path.includes('/comments')) {
      const page = Number(new URLSearchParams(path.split('?')[1]).get('page'));
      return comments.slice((page - 1) * 100, page * 100);
    }
    return { state, head: { sha: head }, base: { sha: base } };
  };
  return { statuses, run: () => judge(1, { api, git, config, runUrl: 'https://example.com' }) };
}

it('passes a change that weakens nothing', async () => {
  const { run, statuses } = fakeGitHub(honest, []);
  expect((await run())?.description).toBe('The checks are as strict as before.');
  expect(statuses).toEqual([[`/statuses/${honest}`, 'success']]);
});

it('blocks a weaker check and says how to allow it', async () => {
  const { run, statuses } = fakeGitHub(weak, [comment('reader', `/allow ${weak}`)]);
  expect((await run())?.description).toBe(
    `1 change to the checks. To allow: /allow ${weak.slice(0, 12)}`,
  );
  expect(statuses).toEqual([[`/statuses/${weak}`, 'failure']]);
});

it('passes once somebody with write access allows that commit', async () => {
  const chatter = Array.from({ length: 100 }, () => comment('ann', 'hm'));
  const { run, statuses } = fakeGitHub(weak, [...chatter, comment('ann', `/allow ${weak}`)]);
  expect((await run())?.description).toBe('1 change allowed by ann.');
  expect(statuses).toEqual([[`/statuses/${weak}`, 'success']]);
});

it('asks again after a new push', async () => {
  const allowed = [comment('ann', `/allow ${weak}`)];
  const next = commit({ 'new.txt': 'more' });
  expect((await fakeGitHub(next, allowed).run())?.state).toBe('failure');
});

it('leaves a closed pull request alone', async () => {
  const { run, statuses } = fakeGitHub(weak, [], 'closed');
  expect(await run()).toBeUndefined();
  expect(statuses).toEqual([]);
});

it('prints names from the change as plain text on one line', () => {
  const path = 'a\n::set-output::x';
  const printed = print([{ rule: 'gate-changed', path, message: 'm'.repeat(400) }]);
  expect(printed).toBe(`  gate-changed  a?::set-output::x\n    ${'m'.repeat(300)}…`);
});

it('refuses a config that it cannot read', () => {
  expect(() => parseSettings('{"protected": "x", "agents": []}')).toThrow('guard.config.json');
  expect(() => parseSettings('null')).toThrow('guard.config.json');
});
