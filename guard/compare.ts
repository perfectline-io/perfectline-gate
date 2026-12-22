import { compareConfigs } from './config.ts';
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
