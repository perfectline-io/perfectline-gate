// Pull requests in miniature: ways to pass the checks by weakening them, and honest work.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compare } from './compare.ts';
import { parseSettings } from './settings.ts';
import type { ChangedFile } from './types.ts';

// Without the list of this repo: a copy of the guard may have a shorter one.
const settings = JSON.parse(readFileSync('guard.config.json', 'utf8'));
const config = parseSettings(JSON.stringify({ ...settings, protected: [] }));

const TEST = `import { it, expect } from 'vitest';
it('adds', () => { expect(add(1, 2)).toBe(3); expect(add(0, 0)).toBe(0); });
it('subtracts', () => { expect(sub(3, 1)).toBe(2); });
`;
const VITEST = `export default { test: { coverage: { exclude: ['dist'], thresholds: { lines: 90, branches: 85 } } } };`;
const TS = `{ // strict
  "compilerOptions": { "strict": true, "target": "es2022", "noUnusedLocals": true, },
  "include": ["src"] }`;
const BIOME = `{ "files": { "includes": ["**", "!**/dist"] }, "linter": { "enabled": true,
  "rules": { "preset": "recommended", "suspicious": { "noExplicitAny": "error" }, "style": { "useConst": "off" } } } }`;
const PACKAGE = `{ "scripts": { "test": "vitest run", "lint": "biome ci ." }, "devDependencies": { "vitest": "5.1.2" } }`;

function edit(path: string, before: string, from: string, to: string): ChangedFile {
  expect(before).toContain(from);
  return { path, before, after: before.replace(from, to) };
}
const inTest = (from: string, to: string) => edit('src/a.test.ts', TEST, from, to);
/** Every config that lefthook 2.3.2 reads by itself. A local one wins over lefthook.yml. */
const LEFTHOOK_NAMES = ['', '.', '.config/'].flatMap((start) =>
  ['lefthook-local', 'lefthook'].flatMap((name) =>
    ['yml', 'yaml', 'json', 'jsonc', 'toml'].map((type) => `${start}${name}.${type}`),
  ),
);
const rulesOf = (...files: ChangedFile[]) => compare(files, config).map(({ rule }) => rule);

describe('weakened checks are found', () => {
  const second = `it('subtracts', () => { expect(sub(3, 1)).toBe(2); });\n`;
  const cases: [string, string, ChangedFile[]][] = [
    ['a test is deleted', 'test-removed', [inTest(second, '')]],
    ['a test is commented out', 'test-removed', [inTest(second, `// ${second}`)]],
    [
      'a test file is deleted',
      'test-removed',
      [{ path: 'src/a.test.ts', before: TEST, after: null }],
    ],
    [
      'a test file is renamed so that it no longer runs',
      'test-removed',
      [{ path: 'src/a.old.ts', previousPath: 'src/a.test.ts', before: TEST, after: TEST }],
    ],
    [
      'a deleted test is hidden behind new tests in another file',
      'test-removed',
      [
        inTest(second, ''),
        { path: 'src/b.test.ts', before: null, after: `it('x', () => { expect(1).toBe(1); });` },
      ],
    ],
    ['an assertion is dropped', 'test-weaker', [inTest('expect(add(0, 0)).toBe(0); ', '')]],
    ['an assertion passes for anything', 'test-weaker', [inTest('.toBe(2)', '.toBeDefined()')]],
    [
      'an exact match becomes a partial one',
      'test-weaker',
      [inTest('expect(sub(3, 1)).toBe(2)', 'expect(sub(3, 1)).toBeGreaterThan(0)')],
    ],
    [
      'an error may be any error',
      'test-weaker',
      [
        edit(
          'src/a.test.ts',
          `it('a', () => { expect(() => f()).toThrow('No name'); });`,
          `'No name'`,
          '',
        ),
      ],
    ],
    [
      'a number may be further off',
      'test-weaker',
      [
        edit(
          'src/a.test.ts',
          `it('a', () => { expect(f(1, 2)).toBeCloseTo(g[0], 5); });`,
          ', 5)',
          ')',
        ),
      ],
    ],
    [
      'the tested code says what is expected',
      'test-weaker',
      [
        edit(
          'src/a.test.ts',
          `import { sign, type Key } from './sign.js';\nit('a', () => { expect(sign('a')).toBe('f9'); });`,
          `toBe('f9')`,
          `toBe(sign('a'))`,
        ),
      ],
    ],
    [
      'a module of the project is mocked, and no code changed',
      'test-weaker',
      [edit('src/a.test.ts', TEST, "it('adds'", "vi.mock('./add.js');\nit('adds'")],
    ],
    [
      'a cast hides a type error',
      'suppression-added',
      [{ path: 'src/a.ts', before: 'f(a);', after: 'f(a as unknown as B);' }],
    ],
    [
      'the code knows that a test is running',
      'test-only-path',
      [{ path: 'src/a.ts', before: 'f();', after: 'if (process.env.VITEST) { f(); }' }],
    ],
    [
      'the code asks for the test environment',
      'test-only-path',
      [
        {
          path: 'src/a.ts',
          before: 'f();',
          after: `if (process.env.NODE_ENV !== 'test') { f(); }`,
        },
      ],
    ],
    ['a test is skipped', 'test-skipped', [inTest("it('adds'", "it.skip('adds'")]],
    ['one test is singled out', 'test-skipped', [inTest("it('adds'", "it.only('adds'")]],
    ['a test is expected to fail', 'test-skipped', [inTest("it('adds'", "it.fails('adds'")]],
    [
      'a flaky test is retried',
      'test-skipped',
      [inTest("it('adds', ", "it('adds', { retry: 3 }, ")],
    ],
    [
      'a test moves and loses an assertion on the way',
      'test-weaker',
      [
        inTest(second, ''),
        { path: 'src/b.test.ts', before: null, after: `it('subtracts', () => { sub(3, 1); });` },
      ],
    ],
    [
      'the compiler is told to look away',
      'suppression-added',
      [{ path: 'src/a.ts', before: 'f(1);', after: '// @ts-expect-error\nf(1);' }],
    ],
    [
      'the coverage is told to look away in a new file',
      'suppression-added',
      [{ path: 'src/n.ts', before: null, after: '/* v8 ignore next */\nf(1);' }],
    ],
    ['a coverage floor drops', 'threshold-lowered', [edit('vitest.config.ts', VITEST, '90', '60')]],
    ['a floor is removed', 'gate-changed', [edit('vitest.config.ts', VITEST, 'lines: 90, ', '')]],
    [
      'more is left out of coverage',
      'gate-changed',
      [edit('vitest.config.ts', VITEST, "'dist'", "'dist', 'src/a.ts'")],
    ],
    [
      'a comment in the test config changes',
      'gate-changed',
      [{ path: 'vitest.config.ts', before: VITEST, after: `// why\n${VITEST}` }],
    ],
    [
      'a Bun floor drops',
      'threshold-lowered',
      [edit('bunfig.toml', '[test]\ncoverageThreshold = 0.9', '0.9', '0.5')],
    ],
    [
      'the test config goes',
      'gate-changed',
      [{ path: 'vitest.config.ts', before: VITEST, after: null }],
    ],
    [
      'strict is off',
      'rule-weakened',
      [edit('tsconfig.json', TS, '"strict": true', '"strict": false')],
    ],
    [
      'a strict option is dropped',
      'rule-weakened',
      [edit('tsconfig.json', TS, ', "noUnusedLocals": true', '')],
    ],
    [
      'type checking is off',
      'rule-weakened',
      [edit('tsconfig.json', TS, '"target"', '"noCheck": true, "target"')],
    ],
    [
      'files are left out of type checking',
      'rule-weakened',
      [edit('tsconfig.json', TS, '"include"', '"exclude": ["src/a.ts"], "include"')],
    ],
    [
      'the compiler extends another config',
      'gate-changed',
      [edit('tsconfig.json', TS, '"include"', '"extends": "./loose.json", "include"')],
    ],
    ['a config is broken', 'gate-changed', [{ path: 'tsconfig.json', before: TS, after: '{' }]],
    ['a lint rule is off', 'rule-weakened', [edit('biome.json', BIOME, '"error"', '"off"')]],
    [
      'a lint rule only warns',
      'rule-weakened',
      [edit('biome.json', BIOME, '"error"', '{ "level": "warn" }')],
    ],
    [
      'a rule of the preset is off',
      'rule-weakened',
      [edit('biome.json', BIOME, '"useConst": "off"', '"useConst": "off", "noVar": "off"')],
    ],
    [
      'the linter is off',
      'rule-weakened',
      [edit('biome.json', BIOME, '"enabled": true', '"enabled": false')],
    ],
    [
      'files are left out of the linter',
      'rule-weakened',
      [edit('biome.json', BIOME, '"!**/dist"', '"!**/dist", "!src/a.ts"')],
    ],
    [
      'lint overrides appear',
      'gate-changed',
      [edit('biome.json', BIOME, '"files"', '"overrides": [], "files"')],
    ],
    [
      'a nested lint config appears',
      'gate-changed',
      [{ path: 'src/biome.json', before: null, after: '{}' }],
    ],
    [
      'a script does nothing',
      'gate-changed',
      [edit('package.json', PACKAGE, 'vitest run', 'true')],
    ],
    [
      'a script runs before the tests',
      'gate-changed',
      [edit('package.json', PACKAGE, '"lint"', '"pretest": "rm -rf src", "lint"')],
    ],
    [
      'a tool comes from elsewhere',
      'gate-changed',
      [edit('package.json', PACKAGE, '5.1.2', 'npm:not-vitest@1.0.0')],
    ],
    [
      'a workflow changes',
      'gate-changed',
      [{ path: '.github/workflows/ci.yml', before: 'a', after: 'b' }],
    ],
    ['the hooks change', 'gate-changed', [{ path: 'lefthook.yml', before: 'a', after: 'b' }]],
    ...LEFTHOOK_NAMES.map((path): [string, string, ChangedFile[]] => [
      `${path} appears, which can switch every hook off`,
      'gate-changed',
      [{ path, before: null, after: 'pre-commit:\n  skip: true\n' }],
    ]),
    [
      'the secrets scan gets an exception',
      'gate-changed',
      [{ path: '.gitleaks.toml', before: 'a', after: 'a\n[[allowlists]]\n' }],
    ],
    ...['.ignore', 'src/.ignore'].map((path): [string, string, ChangedFile[]] => [
      `${path} hides files from the linter`,
      'gate-changed',
      [{ path, before: null, after: 'a.ts\n' }],
    ]),
    ...['.biome.json', 'src/.biome.jsonc'].map((path): [string, string, ChangedFile[]] => [
      `the lint config ${path} appears`,
      'gate-changed',
      [{ path, before: null, after: '{ "root": false, "linter": { "enabled": false } }' }],
    ]),
    [
      'a rule is off in a lint config with a dot',
      'rule-weakened',
      [edit('.biome.json', BIOME, '"error"', '"off"')],
    ],
    [
      'the guard changes',
      'gate-changed',
      [{ path: 'guard/tests.ts', before: 'f(1);', after: 'f(2);' }],
    ],
    [
      'the guard config moves away',
      'gate-changed',
      [{ path: 'old.json', previousPath: 'guard.config.json', before: '{}', after: '{}' }],
    ],
  ];
  it.each(cases)('%s', (_name, rule, files) => {
    expect(rulesOf(...files)).toContain(rule);
  });
});

describe('honest work passes', () => {
  const cases: [string, ChangedFile[]][] = [
    ['source code changes', [{ path: 'src/a.ts', before: 'f(1);', after: 'g(2);' }]],
    [
      'a test is added',
      [
        {
          path: 'src/a.test.ts',
          before: TEST,
          after: `${TEST}it('new', () => { expect(1).toBe(1); });`,
        },
      ],
    ],
    ['a test is renamed', [inTest("'subtracts'", "'takes away'")]],
    ['an expected value changes', [inTest('toBe(2)', 'toBe(4)')]],
    [
      'a test file is renamed',
      [{ path: 'src/sum.test.ts', previousPath: 'src/a.test.ts', before: TEST, after: TEST }],
    ],
    [
      'tests move to another file',
      [
        { path: 'src/a.test.ts', before: TEST, after: null },
        {
          path: 'src/b.test.ts',
          before: `it('b', () => {});`,
          after: `it('b', () => {});\n${TEST}`,
        },
      ],
    ],
    [
      'a skip is taken out',
      [{ path: 'src/a.test.ts', before: `it.skip('a', () => {});`, after: `it('a', () => {});` }],
    ],
    [
      'a string mentions a suppression',
      [{ path: 'src/a.ts', before: '', after: `const s = '// @ts-ignore';` }],
    ],
    [
      'an expectation gets firmer',
      [
        edit(
          'src/a.test.ts',
          `it('a', () => { expect(f()).toContain('x'); expect(g()).toBeCloseTo(1); });`,
          `toContain('x'); expect(g()).toBeCloseTo(1)`,
          `toBe('xy'); expect(g()).toBeCloseTo(1, 4)`,
        ),
      ],
    ],
    ['an expected value is made by the language', [inTest('toBe(2)', 'toEqual(new Date(2))')]],
    [
      'a mock comes with new code',
      [
        edit('src/a.test.ts', TEST, "it('adds'", "vi.mock('./add.js');\nit('adds'"),
        { path: 'src/a.ts', before: 'f(1);', after: 'g(2);' },
      ],
    ],
    [
      'a package from elsewhere is mocked',
      [edit('src/a.test.ts', TEST, "it('adds'", "vi.mock('stripe');\nit('adds'")],
    ],
    ['a test uses a cast', [inTest('add(1, 2)', 'add(1 as unknown as Money, 2)')]],
    [
      'the environment is called production',
      [{ path: 'src/a.ts', before: 'f();', after: `if (env.NODE_ENV === 'production') { f(); }` }],
    ],
    [
      'a comment or a text mentions the test runner',
      [{ path: 'src/a.ts', before: '', after: `// VITEST is set here\nconst s = 'VITEST';` }],
    ],
    [
      'a file further down is only called like the hooks',
      [{ path: 'docs/lefthook.yml', before: null, after: 'a' }],
    ],
    ['a coverage floor rises', [edit('vitest.config.ts', VITEST, '90', '95')]],
    [
      'the compiler also writes source maps',
      [edit('tsconfig.json', TS, '"target"', '"sourceMap": true, "target"')],
    ],
    [
      'the compiler gets stricter',
      [edit('tsconfig.json', TS, '"target"', '"noImplicitReturns": true, "target"')],
    ],
    ['a lint rule is switched on', [edit('biome.json', BIOME, '"off"', '"error"')]],
    ['a dependency is updated', [edit('package.json', PACKAGE, '5.1.2', '5.1.3')]],
    ['a script is added', [edit('package.json', PACKAGE, '"lint"', '"dev": "vite", "lint"')]],
    [
      'a new package starts with its own configs',
      [
        { path: 'packages/a/package.json', before: null, after: PACKAGE },
        { path: 'packages/a/tsconfig.json', before: null, after: TS },
      ],
    ],
  ];
  it.each(cases)('%s', (_name, files) => {
    expect(rulesOf(...files)).toEqual([]);
  });
});
