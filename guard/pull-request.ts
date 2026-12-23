// Judges a pull request on GitHub and puts the verdict on its newest commit.

import { approvers, type Comment } from './approval.ts';
import { compare } from './compare.ts';
import { changedFiles, type Git } from './git.ts';
import type { Finding, GuardConfig } from './types.ts';

/** Calls GitHub's API for this repo: `api('GET', '/pulls/1')`. */
export type Api = (method: string, path: string, body?: unknown) => Promise<unknown>;

interface PullRequest {
  state: string;
  head: { sha: string };
  base: { sha: string };
}

export interface Verdict {
  state: 'success' | 'failure';
  description: string;
  findings: Finding[];
  head: string;
}

const CONTEXT = 'Gate guard';

async function allComments(api: Api, number: number): Promise<Comment[]> {
  const comments: Comment[] = [];
  for (let page = 1; ; page += 1) {
    const path = `/issues/${number}/comments?per_page=100&page=${page}`;
    const batch = (await api('GET', path)) as Comment[];
    comments.push(...batch);
    if (batch.length < 100) {
      return comments;
    }
  }
}

async function mayWrite(api: Api, login: string): Promise<boolean> {
  const path = `/collaborators/${encodeURIComponent(login)}/permission`;
  const { permission } = (await api('GET', path)) as { permission: string };
  return permission === 'admin' || permission === 'write';
}

async function allowedBy(
  api: Api,
  number: number,
  head: string,
  agents: string[],
): Promise<string | undefined> {
  for (const login of new Set(approvers(await allComments(api, number), head, agents))) {
    if (await mayWrite(api, login)) {
      return login;
    }
  }
  return undefined;
}

export async function judge(
  number: number,
  { api, git, config, runUrl }: { api: Api; git: Git; config: GuardConfig; runUrl: string },
): Promise<Verdict | undefined> {
  const pull = (await api('GET', `/pulls/${number}`)) as PullRequest;
  if (pull.state !== 'open') {
    return undefined;
  }
  const head = pull.head.sha;
  git('fetch', '--no-tags', '--quiet', 'origin', pull.base.sha, head);
  const findings = compare(changedFiles(git, pull.base.sha, head), config);
  const person = findings.length > 0 && (await allowedBy(api, number, head, config.agents));
  const amount = `${findings.length} ${findings.length === 1 ? 'change' : 'changes'}`;
  const verdict: Verdict =
    findings.length === 0
      ? { state: 'success', description: 'The checks are as strict as before.', findings, head }
      : person
        ? { state: 'success', description: `${amount} allowed by ${person}.`, findings, head }
        : {
            state: 'failure',
            description: `${amount} to the checks. To allow: /allow ${head.slice(0, 12)}`,
            findings,
            head,
          };
  await api('POST', `/statuses/${head}`, {
    state: verdict.state,
    context: CONTEXT,
    description: verdict.description.slice(0, 140),
    target_url: runUrl,
  });
  return verdict;
}
