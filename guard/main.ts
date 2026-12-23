// npm run guard -- [base] [head]   compares two commits; origin/main and HEAD by default
// In .github/workflows/gate-guard.yml it judges the pull request of the event instead.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compare } from './compare.ts';
import { changedFiles, gitIn } from './git.ts';
import { type Api, judge } from './pull-request.ts';
import { describe } from './report.ts';
import { parseSettings } from './settings.ts';

const root = join(import.meta.dirname, '..');
const git = gitIn(root);
const config = parseSettings(readFileSync(join(root, 'guard.config.json'), 'utf8'));

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

function setting(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set.`);
  }
  return value;
}

function githubApi(): Api {
  const [url, repo, token] = ['GITHUB_API_URL', 'GITHUB_REPOSITORY', 'GH_TOKEN'].map(setting);
  return async (method, path, body) => {
    const response = await fetch(`${url}/repos/${repo}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw new Error(`GitHub answered ${response.status} to ${method} ${path}`);
    }
    return response.json();
  };
}

async function onGitHub(): Promise<void> {
  const event = JSON.parse(readFileSync(setting('GITHUB_EVENT_PATH'), 'utf8'));
  const runUrl = `${setting('GITHUB_SERVER_URL')}/${setting('GITHUB_REPOSITORY')}/actions/runs/${setting('GITHUB_RUN_ID')}`;
  const number: number = event.pull_request?.number ?? event.issue.number;
  const verdict = await judge(number, { api: githubApi(), git, config, runUrl });
  if (verdict === undefined) {
    say('The pull request is closed: nothing to judge.');
    return;
  }
  say(`${verdict.head}: ${verdict.description}\n${describe(verdict.findings)}`);
}

function here(base = 'origin/main', head = 'HEAD'): void {
  const findings = compare(changedFiles(git, base, head), config);
  if (findings.length === 0) {
    say('The checks are as strict as before.');
    return;
  }
  console.error(`These changes need a person's yes:\n${describe(findings)}`);
  process.exitCode = 1;
}

if (process.argv[2] === '--github') {
  await onGitHub();
} else {
  here(process.argv[2], process.argv[3]);
}
