import { defineConfig } from 'vitest/config';

// `mode` is 'ratchet' under `npm run coverage:ratchet` (vitest --mode ratchet).
// It is 'secrets' under `npm run test:secrets`, the slow tests of the secrets scan.
// A CLI flag rather than an env var so the script runs in any shell, cmd.exe too.
export default defineConfig(({ mode }) => ({
  test: {
    include: mode === 'secrets' ? ['scripts/**/*.test.ts'] : ['{src,guard}/**/*.test.ts'],
    // The first scan on a machine downloads Gitleaks.
    testTimeout: mode === 'secrets' ? 60_000 : 5_000,
    coverage: {
      provider: 'v8',
      // text-summary for the hook output; json (coverage/coverage-final.json)
      // for tools that read Istanbul coverage.
      reporter: ['text-summary', 'json'],
      // Listing src/** means a file no test imports still counts, at 0%.
      include: ['src/**', 'guard/**'],
      // main.ts and run-old-tests.ts only connect the tested parts to the command
      // line, git and GitHub. `npm run prove` runs both.
      exclude: [
        '**/*.test.*',
        '**/*.d.ts',
        'guard/main.ts',
        'guard/run-old-tests.ts',
        'guard/types.ts',
      ],
      // A floor, not a target. Set it to today's numbers, rounded down, and
      // raise it when coverage rises (`npm run coverage:ratchet`).
      thresholds: {
        'src/**': { lines: 90, functions: 90, branches: 85, statements: 90 },
        // The guard has a floor of its own. Under a shared one, its tests
        // would make up for missing ones in your code.
        'guard/**': { lines: 95, functions: 95, branches: 90, statements: 95 },
        // On demand only: in the hook, autoUpdate would rewrite this file
        // mid-commit and leave it dirty.
        autoUpdate: mode === 'ratchet' ? (n: number) => Math.floor(n) : false,
      },
    },
  },
}));
