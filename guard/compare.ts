import { compareConfigs } from './config.ts';
import { changedFiles, type Git } from './git.ts';
import { compareHidden } from './ignored.ts';
import { compareSource } from './look-away.ts';
import { compareTests } from './tests.ts';
import type { ChangedFile, Finding, GuardConfig } from './types.ts';

/** Everything in a change that makes the checks demand less, or that only a person can judge. */
export function compare(files: ChangedFile[], config: GuardConfig): Finding[] {
  return [
    ...compareTests(files, config.tests),
    ...compareSource(files, config.tests),
    ...compareConfigs(files, config),
  ];
}

/** The same for two commits: what `head` changed since it left `base`. */
export function compareCommits(
  git: Git,
  base: string,
  head: string,
  config: GuardConfig,
): Finding[] {
  const from = git('merge-base', base, head).trim();
  return [...compare(changedFiles(git, from, head), config), ...compareHidden(git, from, head)];
}
