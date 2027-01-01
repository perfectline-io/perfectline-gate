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

const ANYWHERE = [
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  'pnpm-workspace.yaml',
  '.pnpmfile.cjs',
  '.pnpmfile.mjs',
  'binding.gyp',
  '.gitattributes',
  'postcss.config.cjs',
  'postcss.config.ts',
  '.postcssrc',
  '.postcssrc.json',
];
// A name can hold a line break, and U+2028 is one for a regular expression too.
const FOLDERS = ['', 'src/', 'packages/a/', 'src/a\nb/', 'src/a\rb/', 'src/a\u2028b/'];

it.each(ANYWHERE)('asks a person when %s comes, changes or goes, in every folder', (name) => {
  for (const path of FOLDERS.map((folder) => folder + name)) {
    expect(rulesOf(path, null, 'a')).toEqual(['gate-changed']);
    expect(rulesOf(path, 'a', 'b')).toEqual(['gate-changed']);
    expect(rulesOf(path, 'a', null)).toEqual(['gate-changed']);
  }
});

it.each(['.github/workflows/a\nb.yml', 'guard/a\nb/c.ts', 'a\nb/.ignore'])(
  'asks a person about %j, a name with a line break',
  (path) => {
    expect(rulesOf(path, null, 'a')).toEqual(['gate-changed']);
  },
);

it('asks a person about a file whose name it cannot read, whatever it holds', () => {
  expect(rulesOf('src/\uFFFD/a.ts', null, 'a')).toEqual(['gate-changed']);
  expect(rulesOf('src/é/a.ts', null, 'a')).toEqual([]);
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
  ['the preset is smaller', { linter: { rules: { preset: 'none' } } }],
  ['the recommended rules are off', { linter: { rules: { recommended: false } } }],
  ['the linter looks at fewer files', { linter: { includes: ['**', '!src/**'] } }],
  ['a file may be larger', { files: { maxSize: 1 } }],
  ['the linter leaves out a domain', { linter: { domains: { project: 'none' } } }],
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

const options = (before: object, after: object) =>
  rulesOf('tsconfig.json', { compilerOptions: before }, { compilerOptions: after });

it.each([
  ['outDir', 'src'],
  ['incremental', true],
  ['tsBuildInfoFile', 'src/info.json'],
  ['checkJs', false],
  ['paths', { vitest: ['./loose.d.ts'] }],
  ['anOptionOfTomorrow', true],
  // Each of these can make an error go away.
  ['target', 'es2023'],
  ['lib', ['es2023', 'dom']],
  ['module', 'preserve'],
  ['moduleResolution', 'bundler'],
  ['jsx', 'preserve'],
  ['declaration', false],
  ['allowSyntheticDefaultImports', true],
  ['esModuleInterop', true],
  ['experimentalDecorators', true],
  ['importHelpers', false],
])('asks a person about the compiler option %s', (option, value) => {
  expect(options({ strict: true }, { strict: true, [option]: value })).toEqual(['gate-changed']);
});

it.each([
  'sourceMap',
  'inlineSourceMap',
  'inlineSources',
  'declarationMap',
  'removeComments',
  'newLine',
  'pretty',
])('asks nobody about the compiler option %s, which only changes what is written', (option) => {
  expect(options({}, { [option]: true })).toEqual([]);
});

it.each([
  'skipLibCheck',
  'skipDefaultLibCheck',
  'allowUnreachableCode',
  'allowUnusedLabels',
  'noCheck',
])('finds it when %s is switched on, or no longer off', (option) => {
  expect(options({}, { [option]: true })).toEqual(['rule-weakened']);
  expect(options({ [option]: false }, {})).toEqual(['rule-weakened']);
  expect(options({ [option]: true }, {})).toEqual([]);
  expect(options({}, { [option]: false })).toEqual([]);
});

it.each([
  ['a project goes', { references: [{ path: 'a' }, { path: 'b' }] }, { references: [] }],
  ['other files are listed', { files: ['a.ts', 'b.ts'] }, { files: ['a.ts'] }],
  ['it extends another config', { extends: './a.json' }, { extends: './b.json' }],
  ['a tool has settings there', { vueCompilerOptions: { strictTemplates: true } }, {}],
])('asks a person when in tsconfig.json %s', (_name, before, after) => {
  expect(rulesOf('tsconfig.json', before, after)).toEqual(['gate-changed']);
});

it('finds it when the compiler leaves out its default folders again', () => {
  expect(rulesOf('tsconfig.json', { exclude: ['a'] }, {})).toEqual(['rule-weakened']);
  expect(rulesOf('tsconfig.json', { exclude: ['a'] }, { exclude: [] })).toEqual([]);
});

it.each([
  ['package.json', '{ "scripts": { "lint": "true" }, "scripts": { "lint": "biome ci ." } }'],
  ['tsconfig.json', '{ "compilerOptions": { "strict": true, "strict": true } }'],
  ['biome.json', '{ "overrides": [{ "a": 1, "a": 1 }] }'],
])('asks a person when a key stands twice in %s, since tools differ on that', (path, twice) => {
  expect(rulesOf(path, JSON.stringify(JSON.parse(twice)), twice)).toEqual(['gate-changed']);
});

it('reads on when no key stands twice, also in a list or beside a text that looks like a key', () => {
  const lint = { overrides: [{ includes: ['a'], linter: {} }, { includes: ['b'] }] };
  expect(rulesOf('biome.json', lint, { ...lint, $schema: 'b' })).toEqual([]);
  const before = { description: 'a ": b', scripts: { a: 'echo "x": {' }, files: ['"y":'] };
  expect(rulesOf('package.json', before, { ...before, version: '1.0.1' })).toEqual([]);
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

const KINDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'catalog',
];
const inKind = (kind: string, version: string) =>
  rulesOf('package.json', { [kind]: { vitest: '5.1.2' } }, { [kind]: { vitest: version } });

it.each(KINDS)('asks a person about a package from elsewhere in %s', (kind) => {
  expect(inKind(kind, 'file:x')).toEqual(['gate-changed']);
});

it('asks a person about a package from elsewhere in a catalog with a name', () => {
  const catalogs = (version: string) => ({ catalogs: { a: { x: '1.0.0' }, b: { x: version } } });
  expect(rulesOf('package.json', catalogs('1.0.0'), catalogs('file:x'))).toEqual(['gate-changed']);
  expect(rulesOf('package.json', catalogs('1.0.0'), catalogs('1.0.1'))).toEqual([]);
});

it.each([
  './x',
  '../x',
  '..\\x',
  '.\\x.y',
  '.',
  '..',
  '~/x',
  '/x',
  'C:\\x',
  'x.tgz',
  'x.tar.gz',
  'x.tar',
  'X.TGZ',
  '~',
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
