import type { GuardConfig } from './types.ts';

/** Always protected, whatever the config says. */
export const ALWAYS_PROTECTED = [
  '.github/workflows/**',
  '.github/actions/**',
  '**/CODEOWNERS',
  'guard/**',
  'guard.config.json',
];

export function parseSettings(source: string): GuardConfig {
  const given: unknown = JSON.parse(source);
  const { protected: globs, tests, agents } = (given ?? {}) as Record<string, unknown>;
  if (!isList(globs) || !isList(tests) || !isList(agents)) {
    throw new Error(
      'guard.config.json needs "protected", "tests" and "agents", all lists of text.',
    );
  }
  return { protected: [...ALWAYS_PROTECTED, ...globs], tests, agents };
}

function isList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
