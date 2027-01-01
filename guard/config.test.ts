// Settings files that can switch a check off without a word in the checks themselves.

import { expect, it } from 'vitest';
import { compare } from './compare.ts';
import { parseSettings } from './settings.ts';

const config = parseSettings('{ "protected": [], "tests": [], "agents": [] }');

type Side = object | string | null;
const text = (side: Side) =>
  typeof side === 'string' || side === null ? side : JSON.stringify(side);
const rulesOf = (path: string, before: Side, after: Side) =>
  compare([{ path, before: text(before), after: text(after) }], config).map(({ rule }) => rule);

it.each([
  '.npmrc',
  'packages/a/.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  'pnpm-workspace.yaml',
  '.pnpmfile.cjs',
  'binding.gyp',
  '.gitattributes',
  'src/.gitattributes',
  'postcss.config.cjs',
  '.postcssrc',
  '.postcssrc.json',
])('asks a person when %s comes, changes or goes', (path) => {
  expect(rulesOf(path, null, 'a')).toEqual(['gate-changed']);
  expect(rulesOf(path, 'a', 'b')).toEqual(['gate-changed']);
  expect(rulesOf(path, 'a', null)).toEqual(['gate-changed']);
});

it('asks a person when npm-shrinkwrap.json comes, and leaves it to you like any lockfile then', () => {
  expect(rulesOf('npm-shrinkwrap.json', null, '{}')).toEqual(['gate-changed']);
  expect(rulesOf('npm-shrinkwrap.json', '{}', '{ "a": 1 }')).toEqual([]);
  expect(rulesOf('package-lock.json', '{}', '{ "a": 1 }')).toEqual([]);
});

const BIOME = {
  formatter: { enabled: true, lineWidth: 100 },
  assist: { enabled: true, actions: { source: { organizeImports: 'on' } } },
  javascript: { formatter: { quoteStyle: 'single' } },
};
it.each([
  ['the linter is off for one language', { javascript: { linter: { enabled: false } } }],
  ['the formatter is off for one language', { javascript: { formatter: { enabled: false } } }],
  ['the assist is off for one language', { javascript: { assist: { enabled: false } } }],
  ['the linter is off for CSS', { css: { linter: { enabled: false } } }],
  ['the formatter skips files', { formatter: { enabled: true, includes: ['**', '!src/**'] } }],
  ['imports are no longer sorted', { assist: { enabled: true, actions: {} } }],
])('asks a person when in biome.json %s', (_name, change) => {
  expect(rulesOf('biome.json', BIOME, { ...BIOME, ...change })).toEqual(['gate-changed']);
});

it.each(['formatter', 'assist'])('finds it once when the %s is off as a whole', (part) => {
  const before = { [part]: { enabled: true } };
  expect(rulesOf('biome.json', before, { [part]: { enabled: false } })).toEqual(['rule-weakened']);
});

it('asks nobody about a new version in the schema address of biome.json', () => {
  expect(rulesOf('biome.json', { $schema: 'a', ...BIOME }, { $schema: 'b', ...BIOME })).toEqual([]);
});

it.each([
  ['outDir', 'src'],
  ['incremental', true],
  ['tsBuildInfoFile', 'src/info.json'],
  ['checkJs', false],
  ['paths', { vitest: ['./loose.d.ts'] }],
  ['anOptionOfTomorrow', true],
])('asks a person about the compiler option %s', (option, value) => {
  const [before, after] = [{ strict: true }, { strict: true, [option]: value }];
  expect(rulesOf('tsconfig.json', { compilerOptions: before }, { compilerOptions: after })).toEqual(
    ['gate-changed'],
  );
});

it.each([
  'preinstall',
  'install',
  'postinstall',
  'prepublish',
  'preprepare',
  'prepare',
  'postprepare',
  'dependencies',
])('asks a person about a new %s script', (name) => {
  const after = { scripts: { [name]: 'node x.js' } };
  expect(rulesOf('package.json', {}, after)).toEqual(['gate-changed']);
  expect(rulesOf('packages/a/package.json', null, after)).toEqual(['gate-changed']);
  expect(rulesOf('package.json', after, after)).toEqual([]);
});

it('asks once when a new script wraps one that runs during the install', () => {
  const scripts = { prepare: 'lefthook install' };
  const after = { scripts: { ...scripts, preprepare: 'node x.js' } };
  expect(rulesOf('package.json', { scripts }, after)).toEqual(['gate-changed']);
});

it.each(['postcss', 'workspaces', 'pnpm', 'patchedDependencies', 'trustedDependencies'])(
  'asks a person about "%s" in package.json',
  (key) => {
    expect(rulesOf('package.json', {}, { [key]: ['a'] })).toEqual(['gate-changed']);
  },
);

const KINDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const inKind = (kind: string, version: string) =>
  rulesOf('package.json', { [kind]: { vitest: '5.1.2' } }, { [kind]: { vitest: version } });

it.each(KINDS)('asks a person about a package from elsewhere in %s', (kind) => {
  expect(inKind(kind, 'file:x')).toEqual(['gate-changed']);
});

it.each([
  './x',
  '../x',
  '.',
  '..',
  '~/x',
  '/x',
  'C:\\x',
  'x.tgz',
  'x.tar.gz',
  'link:x',
  'workspace:*',
  'npm:not-vitest@1.0.0',
  'someone/vitest',
  'github:someone/vitest',
  'git+ssh://git@example.com/x.git',
  'git@example.com:x.git',
  'https://example.com/x.tgz',
])('asks a person about a package from %s', (version) => {
  expect(inKind('devDependencies', version)).toEqual(['gate-changed']);
});

it.each(['5.1.3', '^5.1.3', '~5.1', '>=5 <6 || 7.x', '*', 'latest', '6.0.0-beta.1+build.2'])(
  'asks nobody about version %s',
  (version) => {
    expect(inKind('devDependencies', version)).toEqual([]);
  },
);

const BUNFIG = '[test]\n# before each run: preload = ["./p.ts"]\ncoverageThreshold = 0.9\n';
it.each([
  ['a setting comes out of a comment', BUNFIG.replace('run: ', 'run:\n'), ['gate-changed']],
  ['a setting appears', `preload = ["./p.ts"]\n${BUNFIG}`, ['gate-changed']],
  ['the floor falls', BUNFIG.replace('0.9', '0.5'), ['threshold-lowered']],
  ['the floor rises', BUNFIG.replace('0.9', '0.95'), []],
  ['only a comment changes', BUNFIG.replace('before each run', 'why'), []],
])('reads bunfig.toml as TOML: %s', (_name, after, expected) => {
  expect(rulesOf('bunfig.toml', BUNFIG, after)).toEqual(expected);
});
