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
  'CODEOWNERS',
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
  ['another setting stands beside the rules', { linter: { rules: { all: false } } }],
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
  ['only a comment changes', BUNFIG.replace('before each run', 'why'), ['gate-changed']],
])('reads bunfig.toml as TOML: %s', (_name, after, expected) => {
  expect(rulesOf('bunfig.toml', BUNFIG, after)).toEqual(expected);
});

const FLOOR_FILES = [
  ...['vitest', 'jest'].flatMap((tool) =>
    ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs', 'json'].map((type) => `${tool}.config.${type}`),
  ),
  'bunfig.toml',
  '.nycrc',
  '.nycrc.json',
  '.c8rc',
  '.c8rc.json',
];
it.each(FLOOR_FILES)('lets %s raise a floor, and asks a person about the rest', (name) => {
  for (const path of [name, `src/${name}`]) {
    const floor = (now: string) => rulesOf(path, 'f({ lines: 80 }) // a', now);
    expect(floor('f({ lines: 90 }) // a')).toEqual([]);
    expect(floor('f({ lines: 70 }) // a')).toEqual(['threshold-lowered']);
    expect(floor('f({ lines: 80 }) // b')).toEqual(['gate-changed']);
    expect(floor('f({ lines:  80 }) // a')).toEqual(['gate-changed']);
    expect(rulesOf(path, null, 'a')).toEqual(['gate-changed']);
    expect(rulesOf(path, 'a', null)).toEqual(['gate-changed']);
  }
});

it.each(['coverageThreshold', 'line', 'lines', 'function', 'functions', 'branches', 'statements'])(
  'knows the floor "%s"',
  (name) => {
    expect(rulesOf('bunfig.toml', `${name} = 0.8`, `${name} = 0.9`)).toEqual([]);
    expect(rulesOf('bunfig.toml', `${name} = 0.8`, `${name} = 0.7`)).toEqual(['threshold-lowered']);
  },
);

it.each([
  ['a name takes the place of the number', '{ lines: 80 }', '{ lines: N }'],
  ['a name and a number change places', '{ lines: N, lines: 80 }', '{ lines: 80, lines: N }'],
  ['the same number is written another way', '{ lines: 80 }', '{ lines: 80.0 }'],
  ['the number gets a zero in front', '{ lines: 10 }', '{ lines: 011 }'],
  ['the number gets an ending', '{ lines: 80 }', '{ lines: 90e-5 }'],
  ['a text with a # in it changes', 'x = "a#b"', 'x = "a#c"'],
  ['a line in a longer text changes', 'x = """\n# a\n"""', 'x = """\n# b\n"""'],
  ['a setting leaves a comment on its line', 'x = 1 # y preload = 2', 'x = 1 # y\npreload = 2'],
])('asks a person when next to a floor %s', (_name, before, after) => {
  expect(rulesOf('bunfig.toml', before, after)).toEqual(['gate-changed']);
});

const inNew = (after: Side) => rulesOf('packages/a/package.json', null, after);

it.each([
  ['a key twice', '{ "name": "a", "name": "a" }'],
  ['a byte order mark', '\uFEFF{}'],
  ['no JSON', '{'],
])('asks a person about a new package.json with %s', (_name, after) => {
  expect(inNew(after)).toEqual(['gate-changed']);
});

it('asks nobody about the scripts and dependencies of a new package.json', () => {
  const after = { scripts: { test: 'x', pretest: 'y' }, dependencies: { b: 'workspace:*' } };
  expect(inNew(after)).toEqual([]);
});

it.each([
  'jest',
  'vitest',
  'eslintConfig',
  'eslintIgnore',
  'lint-staged',
  'nyc',
  'c8',
  'lefthook',
  'husky',
  'overrides',
  'resolutions',
  'postcss',
  'workspaces',
  'pnpm',
  'patchedDependencies',
  'trustedDependencies',
])('asks a person when "%s" comes, changes or goes in package.json', (key) => {
  const [a, b] = [{ [key]: { x: 'a' } }, { [key]: { x: 'b' } }];
  expect(rulesOf('package.json', {}, a)).toEqual(['gate-changed']);
  expect(rulesOf('package.json', a, b)).toEqual(['gate-changed']);
  expect(rulesOf('package.json', a, {})).toEqual(['gate-changed']);
  expect(inNew(a)).toEqual(['gate-changed']);
});

it('asks a person about a new script that pnpm runs during the install', () => {
  const after = { scripts: { 'pnpm:devPreinstall': 'x' } };
  expect(rulesOf('package.json', { scripts: {} }, after)).toEqual(['gate-changed']);
  expect(inNew(after)).toEqual(['gate-changed']);
});

it('counts every character of an existing script, and no comma after a last entry', () => {
  const run = (a: string) => ({ scripts: { a } });
  expect(rulesOf('package.json', run('x {a,}'), run('x {a}'))).toEqual(['gate-changed']);
  expect(rulesOf('package.json', run('x {a,}'), run('x {a }'))).toEqual(['gate-changed']);
  expect(rulesOf('package.json', run('x  a'), run('x a'))).toEqual(['gate-changed']);
  expect(rulesOf('package.json', run('x'), { scripts: {} })).toEqual(['gate-changed']);
  expect(rulesOf('package.json', '{ "files": ["a"] }', '{ "files": ["a",], }')).toEqual([]);
});

it('asks a person about a new script that runs before or after another one', () => {
  const scripts = { lint: 'x' };
  for (const name of ['prelint', 'postlint']) {
    const after = { scripts: { ...scripts, [name]: 'y' } };
    expect(rulesOf('package.json', { scripts }, after)).toEqual(['gate-changed']);
  }
  expect(rulesOf('package.json', { scripts }, { scripts: { ...scripts, fix: 'y' } })).toEqual([]);
});

it.each([
  '.evil',
  ' .evil',
  '..evil',
  '@x',
  'x#y',
  'a\\b',
  ' ~ ',
  'x.tgz ',
  'x.TAR.GZ',
  'é',
  '1\n2',
  5,
  null,
  ['1'],
])('asks a person about the version %j', (version) => {
  const list = (a: unknown) => ({ devDependencies: { a } });
  expect(rulesOf('package.json', list('1'), list(version))).toEqual(['gate-changed']);
  expect(rulesOf('package.json', list(version), list(version))).toEqual([]);
});

it.each([
  '~5.1',
  '>=5 <6 || 7.x',
  '1.0.0 - 2.0.0',
  '*',
  'latest',
  '6.0.0-b.1+c',
  '=1.0.0',
  'a_b',
  '',
])('asks nobody about the version %j', (version) => {
  const list = (a: unknown) => ({ devDependencies: { a } });
  expect(rulesOf('package.json', list('1'), list(version))).toEqual([]);
});

it('asks a person about dependencies that are no list of names with versions', () => {
  const before = { dependencies: { a: '1' } };
  for (const dependencies of [['a@1'], 'a@1', null]) {
    expect(rulesOf('package.json', before, { dependencies })).toEqual(['gate-changed']);
    expect(rulesOf('package.json', { dependencies }, { dependencies })).toEqual([]);
  }
  expect(rulesOf('package.json', before, { catalogs: { a: ['x'] } })).toEqual(['gate-changed']);
});

it('asks nobody when a dependency goes or another key of package.json changes', () => {
  expect(rulesOf('package.json', { dependencies: { a: '1' } }, {})).toEqual([]);
  expect(rulesOf('package.json', {}, { packageManager: 'pnpm@12.0.0', type: 'module' })).toEqual(
    [],
  );
});

it('asks nobody when npm-shrinkwrap.json goes, or comes below the root', () => {
  expect(rulesOf('npm-shrinkwrap.json', '{}', null)).toEqual([]);
  expect(rulesOf('packages/a/npm-shrinkwrap.json', null, '{}')).toEqual([]);
});

const includes = (before: unknown, after: unknown) =>
  rulesOf('biome.json', { files: { includes: before } }, { files: { includes: after } });

it.each([
  ['a glob moves', ['**', '!s/*', 's/x'], ['**', 's/x', '!s/*']],
  ['a glob with ! stands there again', ['**', '!s', 's/x'], ['**', '!s', 's/x', '!s']],
  ['a glob without ! stands there again', ['**', '!s'], ['**', '!s', '**']],
  ['a glob with ! comes', ['**'], ['**', '!s']],
  ['a glob without ! goes', ['**', 's'], ['**']],
  ['one of two equal globs without ! goes', ['a', '!b', 'a'], ['a', '!b']],
  ['the first glob without ! comes', ['!s'], ['!s', 'a']],
  ['the list comes', undefined, ['**']],
  ['the list comes empty', undefined, []],
  ['the list goes', ['**'], undefined],
  ['a list goes that only had globs with !', ['!s'], undefined],
])('finds it when in files.includes of biome.json %s', (_name, before, after) => {
  expect(includes(before, after)).toEqual(['rule-weakened']);
});

it.each([
  ['a glob without ! comes', ['**', '!s'], ['**', '!s', 's/x']],
  ['it comes in the middle', ['a', '!s'], ['a', 'b', '!s']],
  ['a glob with ! goes', ['**', '!s', '!t'], ['**', '!t']],
  ['one of two equal globs with ! goes', ['**', '!s', 'a', '!s'], ['**', 'a', '!s']],
  ['one comes and one with ! goes', ['a', '!s'], ['a', 'b']],
  ['there are only globs with !, and one goes', ['!s', '!t'], ['!t']],
])('asks nobody when in files.includes of biome.json %s', (_name, before, after) => {
  expect(includes(before, after)).toEqual([]);
});

const suspicious = (before: unknown, after: unknown) =>
  rulesOf(
    'biome.json',
    { linter: { rules: { suspicious: before } } },
    { linter: { rules: { suspicious: after } } },
  );
const withLog = { level: 'error', options: { allow: ['log'] } };

it.each(['info', 'warn', 'error'])('asks a person when %s becomes "on"', (level) => {
  expect(suspicious(level, 'on')).toEqual(['gate-changed']);
  expect(suspicious({ noConsole: level }, { noConsole: 'on' })).toEqual(['gate-changed']);
  expect(suspicious({ noConsole: { level } }, { noConsole: { level: 'on' } })).toEqual([
    'gate-changed',
  ]);
});

it.each([
  ['come with a higher level', 'warn', withLog],
  ['come with the rule', undefined, withLog],
  ['change with a higher level', { ...withLog, level: 'warn' }, { level: 'error', options: {} }],
  ['go with a higher level', { ...withLog, level: 'warn' }, 'error'],
  ['go with a rule that was off', { ...withLog, level: 'off' }, undefined],
  ['change alone', withLog, { level: 'error', options: {} }],
])('asks a person when the options of a lint rule %s', (_name, before, after) => {
  expect(suspicious({ noConsole: before }, { noConsole: after })).toEqual(['gate-changed']);
});

it('asks a person when a lint rule or a group is set another way', () => {
  const noConsole = { level: 'error', fix: 'none' };
  expect(suspicious({ noConsole: 'error' }, { noConsole })).toEqual(['gate-changed']);
  expect(suspicious({ noConsole: 'warn' }, 'error')).toEqual(['gate-changed']);
  expect(suspicious('warn', { noConsole: 'error' })).toEqual(['gate-changed']);
  expect(suspicious({ noConsole: 'on' }, { noConsole: 'error' })).toEqual(['gate-changed']);
  expect(suspicious('off', undefined)).toEqual(['gate-changed']);
  expect(suspicious({ noConsole: 'warn' }, {})).toEqual(['rule-weakened']);
  expect(suspicious({}, { noConsole: 'warn' })).toEqual(['rule-weakened']);
  expect(suspicious(undefined, 'warn')).toEqual(['rule-weakened']);
});

it('asks nobody when a lint rule or a group gets a higher level', () => {
  const levels = ['off', 'info', 'warn', 'error'];
  levels.slice(1).forEach((level, index) => {
    expect(suspicious({ noConsole: levels[index] }, { noConsole: level })).toEqual([]);
    expect(suspicious(levels[index], level)).toEqual([]);
    expect(suspicious({ noConsole: level }, { noConsole: levels[index] })).toEqual([
      'rule-weakened',
    ]);
    expect(suspicious(level, levels[index])).toEqual(['rule-weakened']);
  });
  expect(suspicious({ noConsole: 'off' }, { noConsole: 'on' })).toEqual([]);
  expect(suspicious({}, { noConsole: 'on' })).toEqual([]);
  expect(suspicious({}, { noConsole: 'error' })).toEqual([]);
  expect(suspicious({ noConsole: 'off' }, {})).toEqual([]);
  expect(suspicious(undefined, 'error')).toEqual([]);
});

it.each(['biome.json', 'biome.jsonc', '.biome.json', '.biome.jsonc'])(
  'asks a person when %s comes, changes or goes, in every folder',
  (name) => {
    for (const path of [name, `src/${name}`]) {
      expect(rulesOf(path, null, {})).toEqual(['gate-changed']);
      expect(rulesOf(path, {}, { overrides: [] })).toEqual(['gate-changed']);
      expect(rulesOf(path, {}, null)).toEqual(['gate-changed']);
    }
  },
);

it.each([
  'strict',
  'noImplicitAny',
  'strictNullChecks',
  'strictFunctionTypes',
  'strictBindCallApply',
  'strictPropertyInitialization',
  'strictBuiltinIteratorReturn',
  'noImplicitThis',
  'useUnknownInCatchVariables',
  'alwaysStrict',
  'noUnusedLocals',
  'noUnusedParameters',
  'noImplicitReturns',
  'noImplicitOverride',
  'noFallthroughCasesInSwitch',
  'noUncheckedIndexedAccess',
  'noUncheckedSideEffectImports',
  'exactOptionalPropertyTypes',
  'noPropertyAccessFromIndexSignature',
  'forceConsistentCasingInFileNames',
  'isolatedModules',
  'verbatimModuleSyntax',
  'erasableSyntaxOnly',
])('lets the compiler option %s be switched on, and not off', (option) => {
  expect(options({}, { [option]: true })).toEqual([]);
  expect(options({ [option]: true }, {})).toEqual(['rule-weakened']);
  expect(options({}, { [option]: false })).toEqual(['rule-weakened']);
});

it('reads the lists of files in every tsconfig', () => {
  for (const path of ['tsconfig.json', 'tsconfig.build.json', 'packages/a/tsconfig.json']) {
    const lists = (before: object, after: object) => rulesOf(path, before, after);
    expect(lists({ include: ['a', 'b'] }, { include: ['a'] })).toEqual(['rule-weakened']);
    expect(lists({}, { include: ['a'] })).toEqual(['rule-weakened']);
    expect(lists({}, { exclude: ['a'] })).toEqual(['rule-weakened']);
    expect(lists({ include: ['a'] }, { include: ['a', 'b'] })).toEqual([]);
    expect(lists({ include: ['a'] }, {})).toEqual(['rule-weakened']);
    expect(lists({ exclude: ['a', 'b'] }, { exclude: ['a'] })).toEqual([]);
    expect(lists({ $schema: 'a' }, { $schema: 'b' })).toEqual([]);
    expect(rulesOf(path, {}, null)).toEqual(['gate-changed']);
    expect(rulesOf(path, null, { compilerOptions: { strict: false } })).toEqual([]);
  }
});

it('asks nobody about a comment in a JSON file, also behind a character of two units', () => {
  const before = '{ "compilerOptions": { /* 🙂 */ "strict": true } }';
  const after = '{ "compilerOptions": { /* 🙂 why */ "strict": true, } } // 🙂';
  expect(rulesOf('tsconfig.json', before, after)).toEqual([]);
  expect(rulesOf('biome.jsonc', '{}', '{ /* 🙂 */ }')).toEqual([]);
});
