import { defineConfig } from 'vitest/config';

// `mode` is 'ratchet' under `npm run coverage:ratchet` (vitest --mode ratchet).
// A CLI flag rather than an env var so the script runs in any shell, cmd.exe too.
export default defineConfig(({ mode }) => ({
  test: {
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // text-summary for the hook output; json (coverage/coverage-final.json)
      // for tools that read Istanbul coverage.
      reporter: ['text-summary', 'json'],
      // Listing src/** means a file no test imports still counts, at 0%.
      include: ['src/**'],
      exclude: ['**/*.test.*', '**/*.d.ts'],
      // A floor, not a target. Set it to today's numbers, rounded down, and
      // raise it when coverage rises (`npm run coverage:ratchet`).
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 85,
        statements: 90,
        // On demand only: in the hook, autoUpdate would rewrite this file
        // mid-commit and leave it dirty.
        autoUpdate: mode === 'ratchet' ? (n: number) => Math.floor(n) : false,
      },
    },
  },
}));
