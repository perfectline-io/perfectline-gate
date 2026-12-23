// A person allows one exact commit by commenting `/allow <commit>` on the pull request.

export interface Comment {
  user: { login: string; type: string } | null;
  body: string | null;
  created_at: string;
  updated_at: string;
}

const ALLOW = /^\/allow\s+([0-9a-f]{7,40})\s*$/m;

/**
 * The people whose comment allows this commit. Whether they may write to the repo is still to be
 * checked. An edited comment doesn't count: anyone with write access can edit someone else's.
 */
export function approvers(comments: Comment[], head: string, agents: string[]): string[] {
  const excluded = new Set(agents.map((login) => login.toLowerCase()));
  return comments.flatMap(({ user, body, created_at, updated_at }) => {
    const commit = ALLOW.exec(body ?? '')?.[1];
    const isPerson = user?.type === 'User' && !excluded.has(user.login.toLowerCase());
    return user !== null &&
      isPerson &&
      commit &&
      head.startsWith(commit) &&
      created_at === updated_at
      ? [user.login]
      : [];
  });
}
