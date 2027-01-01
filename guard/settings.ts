import type { GuardConfig } from './types.ts';

/** Always protected, whatever the config says. */
export const ALWAYS_PROTECTED = [
  '.github/workflows/**',
  '.github/actions/**',
  '**/CODEOWNERS',
  'guard/**',
  'guard.config.json',
  // Every place where lefthook looks for its config. A local one can switch all hooks off.
  'lefthook.*',
  'lefthook-local.*',
  '.lefthook.*',
  '.lefthook-local.*',
  '.config/lefthook.*',
  '.config/lefthook-local.*',
  // Biome skips what it names, and git doesn't know it.
  '**/.ignore',
  // What the secrets scan looks for, and what it lets through.
  '.gitleaks.toml',
  // Package managers read these before they run a script. One line can give every script to a
  // program that does nothing and succeeds.
  '**/.npmrc',
  '**/.yarnrc',
  '**/.yarnrc.yml',
  '**/pnpm-workspace.yaml',
  '**/.pnpmfile.*',
  // npm builds what it describes during the install, which can run any command.
  '**/binding.gyp',
  // Git can check a file out in an encoding that the linter can't read, and then skips.
  '**/.gitattributes',
  // Vitest loads it before the tests, and it can end the run as a success.
  '**/postcss.config.*',
  '**/.postcssrc*',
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
