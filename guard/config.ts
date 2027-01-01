// Changes to the files that decide what the checks demand.

import { matchesGlob } from './paths.ts';
import { mask } from './source.ts';
import type { ChangedFile, Finding, GuardConfig } from './types.ts';

type Json = Record<string, unknown>;

/** Turns whatever the file holds into an object, or undefined when it can't be read. */
function readJson(source: string | null): Json | undefined {
  if (source === null) {
    return undefined;
  }
  // Comments and a comma after the last entry go. Inside a text both are part of the text.
  const { code, comments } = mask(source);
  const lastCommas = new Set([...code.matchAll(/,(?=\s*[}\]])/g)].map(({ index }) => index));
  const json = source
    .split('')
    .map((char, index) => (comments[index]?.trim() || lastCommas.has(index) ? ' ' : char))
    .join('');
  try {
    const value: unknown = JSON.parse(json);
    return keysIn(value) === keysWritten(json) ? asObject(value) : undefined;
  } catch {
    return undefined;
  }
}

/** Of two keys with the same name, JSON.parse takes the last. Bun can take the first. */
function keysIn(value: unknown): number {
  if (typeof value !== 'object' || value === null) {
    return 0;
  }
  const own = Array.isArray(value) ? 0 : Object.keys(value).length;
  return Object.values(value).reduce((sum: number, inner) => sum + keysIn(inner), own);
}

function keysWritten(json: string): number {
  return [...json.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)].filter(([, colon]) => colon).length;
}

function asObject(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function weakened(path: string, message: string): Finding {
  return { rule: 'rule-weakened', path, message };
}

function needsPerson(path: string, message: string): Finding {
  return { rule: 'gate-changed', path, message };
}

/** Coverage floors: may rise, may not fall. Any other change of the text needs a person. */
const THRESHOLD =
  /\b(coverageThreshold|lines?|functions?|branches|statements)(["']?\s*[:=]\s*)(-?(?:0|[1-9]\d*)(?:\.\d+)?)/g;

/** The text around the floors. */
function besidesFloors(source: string): string[] {
  // Each floor leaves four parts: the text before it, its name, the sign after that, the number.
  return source.split(THRESHOLD).filter((_part, index) => index % 4 !== 3);
}

function compareThresholds(path: string, old: string, now: string): Finding[] {
  if (!same(besidesFloors(old), besidesFloors(now))) {
    return [
      needsPerson(path, 'This file sets what the tests cover, and more than a floor changed.'),
    ];
  }
  const floors = [...now.matchAll(THRESHOLD)];
  return [...old.matchAll(THRESHOLD)].flatMap((match, index) => {
    const floor = floors[index]?.[3];
    // Below zero it is the number of lines that may stay uncovered, not a percentage.
    if (Number(floor) < 0 !== Number(match[3]) < 0) {
      return [needsPerson(path, `The floor for ${match[1]} counts something else than before.`)];
    }
    if (Number(floor) === Number(match[3]) && floor !== match[3]) {
      return [needsPerson(path, `The floor for ${match[1]} is written another way.`)];
    }
    return Number(floor) < Number(match[3])
      ? [
          {
            rule: 'threshold-lowered' as const,
            path,
            message: `The coverage floor for ${match[1]} went from ${match[3]} to ${floor}.`,
          },
        ]
      : [];
  });
}

/** On is stricter. */
const TS_STRICT = new Set(
  `strict noImplicitAny strictNullChecks strictFunctionTypes strictBindCallApply
  strictPropertyInitialization strictBuiltinIteratorReturn noImplicitThis useUnknownInCatchVariables
  alwaysStrict noUnusedLocals noUnusedParameters noImplicitReturns noImplicitOverride
  noFallthroughCasesInSwitch noUncheckedIndexedAccess noUncheckedSideEffectImports
  exactOptionalPropertyTypes noPropertyAccessFromIndexSignature forceConsistentCasingInFileNames
  isolatedModules verbatimModuleSyntax erasableSyntaxOnly`.split(/\s+/),
);
/** Off is stricter. Without a value, some of these only hint at what `false` makes an error. */
const TS_LOOSE = new Set(
  'skipLibCheck skipDefaultLibCheck allowUnreachableCode allowUnusedLabels noCheck'.split(' '),
);
/** These only change the files that the compiler writes. Any other option needs a person. */
const TS_OUTPUT = new Set(
  'sourceMap inlineSourceMap inlineSources declarationMap removeComments newLine pretty'.split(' '),
);

function compareTsconfig(path: string, before: Json, after: Json): Finding[] {
  const old = asObject(before.compilerOptions);
  const now = asObject(after.compilerOptions);
  const findings: Finding[] = [];
  for (const option of new Set([...Object.keys(old), ...Object.keys(now)])) {
    const wasStrict = TS_STRICT.has(option) && old[option] !== false && now[option] !== true;
    const nowLoose = TS_LOOSE.has(option) && old[option] !== true && now[option] !== false;
    if (same(old[option], now[option])) {
      continue;
    }
    if (wasStrict || nowLoose) {
      findings.push(weakened(path, `The compiler option ${option} is less strict.`));
    } else if (![TS_STRICT, TS_LOOSE, TS_OUTPUT].some((known) => known.has(option))) {
      findings.push(
        needsPerson(path, `The compiler option ${option} can change what is type-checked.`),
      );
    }
  }
  const fewer = asList(before.include).some((glob) => !asList(after.include).includes(glob));
  const newlyLimited = before.include === undefined && after.include !== undefined;
  const more = asList(after.exclude).some((glob) => !asList(before.exclude).includes(glob));
  // Without a list of its own, the compiler leaves out its output folder, which may hold code.
  const byDefault = before.exclude !== undefined && after.exclude === undefined;
  if (fewer || newlyLimited || more || byDefault) {
    findings.push(weakened(path, 'Fewer files are type-checked.'));
  }
  // `extends`, `files`, `references`, and the settings of other tools.
  const rest = ({ $schema: _s, compilerOptions: _c, include: _i, exclude: _e, ...left }: Json) =>
    left;
  if (!same(rest(before), rest(after))) {
    findings.push(
      needsPerson(
        path,
        'It extends another config, or names other files or projects, than before.',
      ),
    );
  }
  return findings;
}

const LEVELS: Record<string, number> = { off: 0, info: 1, warn: 2, error: 3, on: 3 };

function levelOf(rule: unknown): number | undefined {
  const level = typeof rule === 'string' ? rule : asObject(rule).level;
  return typeof level === 'string' ? LEVELS[level] : undefined;
}

function isLevel(value: unknown): boolean {
  return typeof value === 'string' && value in LEVELS;
}

/** `on` is the level that Biome gives the rule by itself, which can be lower than the old one. */
function toDefault(old: unknown, now: unknown): boolean {
  const [was, is] = [old, now].map((rule) => (isLevel(rule) ? rule : asObject(rule).level));
  return is === 'on' && ['info', 'warn', 'error'].includes(String(was));
}

/** A whole group can have one level: `"security": "off"`. */
function compareGroup(path: string, group: string, old: unknown, now: unknown): Finding[] {
  if (same(old, now)) {
    return [];
  }
  const [was, is] = [levelOf(old), levelOf(now)];
  if ((is ?? 3) < (was ?? 3)) {
    return [weakened(path, `The lint rules of ${group} are weaker or off.`)];
  }
  const isUnclear =
    is === undefined || (old !== undefined && was === undefined) || toDefault(old, now);
  return isUnclear ? [needsPerson(path, `The lint rules of ${group} are set another way.`)] : [];
}

function compareBiomeRules(path: string, before: Json, after: Json): Finding[] {
  const findings: Finding[] = [];
  for (const group of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (isLevel(before[group]) || isLevel(after[group])) {
      findings.push(...compareGroup(path, group, before[group], after[group]));
      continue;
    }
    const [old, now] = [asObject(before[group]), asObject(after[group])];
    for (const rule of new Set([...Object.keys(old), ...Object.keys(now)])) {
      if (same(old[rule], now[rule])) {
        continue;
      }
      const [was, is] = [levelOf(old[rule]), levelOf(now[rule])];
      const otherOptions = !same(asObject(old[rule]).options, asObject(now[rule]).options);
      // A rule that isn't named has the preset's level, which may be an error.
      if ((is ?? 0) < (was ?? 3)) {
        findings.push(weakened(path, `The lint rule ${group}/${rule} is weaker or off.`));
      } else if (toDefault(old[rule], now[rule])) {
        findings.push(needsPerson(path, `The lint rule ${group}/${rule} has its default level.`));
      } else if (was === is || otherOptions) {
        findings.push(needsPerson(path, `The options of the lint rule ${group}/${rule} changed.`));
      }
    }
  }
  return findings;
}

/** In this list the last match wins, so the order counts, and so does a glob that stands twice. */
function mayLintFewer(before: unknown, after: unknown): boolean {
  if (same(before, after)) {
    return false;
  }
  const [old, now] = [asList(before), asList(after)];
  const excludes = (glob: string) => glob.startsWith('!');
  const rest = now.filter((glob) => excludes(glob) || old.includes(glob));
  const startsToName = rest.length < now.length && old.every(excludes);
  if (!Array.isArray(before) || !Array.isArray(after) || startsToName) {
    return true;
  }
  let kept = 0;
  const lost = old.filter((glob) => {
    const stays = glob === rest[kept];
    kept += stays ? 1 : 0;
    return !stays;
  });
  return kept < rest.length || !lost.every(excludes);
}

function compareBiome(path: string, before: Json, after: Json): Finding[] {
  const [oldLinter, newLinter] = [asObject(before.linter), asObject(after.linter)];
  const findings = compareBiomeRules(path, asObject(oldLinter.rules), asObject(newLinter.rules));
  for (const part of ['linter', 'formatter', 'assist']) {
    const [was, is] = [asObject(before[part]).enabled, asObject(after[part]).enabled];
    if (was !== false && is === false) {
      findings.push(weakened(path, `Biome's ${part} is switched off.`));
    }
  }
  if (mayLintFewer(asObject(before.files).includes, asObject(after.files).includes)) {
    findings.push(weakened(path, 'The list of files to lint changed, and may name fewer.'));
  }
  // What is compared above is taken out. Everything else counts, also a part of Biome that is
  // switched off for one language.
  const rest = (config: Json) => {
    const { $schema: _s, linter, files, formatter, assist, ...left } = config;
    const { rules, enabled: _l, ...lintSettings } = asObject(linter);
    const { includes: _i, ...fileSettings } = asObject(files);
    const { enabled: _f, ...format } = asObject(formatter);
    const { enabled: _a, ...assists } = asObject(assist);
    // `preset` and `recommended`: what is neither a level nor a list of rules.
    const others = Object.entries(asObject(rules)).filter(
      ([, value]) => !isLevel(value) && !same(asObject(value), value),
    );
    return [left, lintSettings, fileSettings, format, assists, others];
  };
  if (!same(rest(before), rest(after))) {
    findings.push(needsPerson(path, 'Overrides or other settings of Biome changed.'));
  }
  return findings;
}

const PACKAGE_CONFIG = [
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
  // Settings of pnpm and Bun: other packages in place of the named ones, and who runs on install.
  'pnpm',
  'patchedDependencies',
  'trustedDependencies',
];
/** npm or pnpm runs these by itself during the install, before any check. */
const ON_INSTALL = new Set(
  `preinstall install postinstall prepublish preprepare prepare postprepare dependencies
  pnpm:devPreinstall`.split(/\s+/),
);
const DEPENDENCIES = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'catalog',
];
/** A version, a range or a tag such as `latest`, and no path, address or archive. */
function isPlainVersion(version: unknown): boolean {
  return (
    typeof version === 'string' &&
    /^[\w .*^~<>=|+-]*$/.test(version) &&
    !/^ *(?:\.|~ *$)/.test(version) &&
    !/\.(?:tgz|tar|tar\.gz) *$/i.test(version)
  );
}

/** Every list of packages in a package.json. Bun takes versions from `catalog` and `catalogs`. */
function packageLists(json: Json): [string, unknown][] {
  const named = Object.entries(asObject(json.catalogs)).map(([name, list]): [string, unknown] => [
    `catalogs.${name}`,
    list,
  ]);
  return [...DEPENDENCIES.map((kind): [string, unknown] => [kind, json[kind]]), ...named];
}

function newInstallScripts(path: string, old: Json, now: Json): Finding[] {
  return Object.keys(now)
    .filter((name) => ON_INSTALL.has(name) && !(name in old))
    .map((name) => needsPerson(path, `The new script "${name}" runs during the install.`));
}

function changedSettings(path: string, before: Json, after: Json): Finding[] {
  return PACKAGE_CONFIG.filter((key) => !same(before[key], after[key])).map((key) =>
    needsPerson(path, `The settings under "${key}" changed.`),
  );
}

function compareVersions(path: string, before: Json, after: Json): Finding[] {
  const lists = new Map(packageLists(before));
  return packageLists(after).flatMap(([kind, packages]) => {
    if (packages !== undefined && !same(asObject(packages), packages)) {
      return same(lists.get(kind), packages)
        ? []
        : [needsPerson(path, `"${kind}" isn't a list of names with versions.`)];
    }
    const versions = asObject(lists.get(kind));
    return Object.entries(asObject(packages))
      .filter(([name, version]) => !same(versions[name], version) && !isPlainVersion(version))
      .map(([name]) => needsPerson(path, `${name} doesn't have a plain version.`));
  });
}

function comparePackage(path: string, before: Json, after: Json): Finding[] {
  const [old, now] = [asObject(before.scripts), asObject(after.scripts)];
  const findings = newInstallScripts(path, old, now);
  for (const name of new Set([...Object.keys(old), ...Object.keys(now)])) {
    // npm runs `pretest` before `test`, so a new one changes what `test` does.
    const wraps = /^(?:pre|post)/.test(name) && name.replace(/^(?:pre|post)/, '') in now;
    if (old[name] !== now[name] && (name in old || (wraps && !ON_INSTALL.has(name)))) {
      findings.push(needsPerson(path, `The script "${name}" does something else, or is gone.`));
    }
  }
  return [
    ...findings,
    ...changedSettings(path, before, after),
    ...compareVersions(path, before, after),
  ];
}

/** Scripts and dependencies of its own don't touch a check that was there before. */
function compareNewPackage(path: string, before: Json, after: Json): Finding[] {
  return [
    ...newInstallScripts(path, {}, asObject(after.scripts)),
    ...changedSettings(path, before, after),
  ];
}

function compareJson(
  file: ChangedFile,
  compare: (path: string, before: Json, after: Json) => Finding[],
): Finding[] {
  const [before, after] = [readJson(file.before), readJson(file.after)];
  if (before === undefined || after === undefined) {
    return [
      needsPerson(file.path, 'This file sets rules for the checks and can no longer be read.'),
    ];
  }
  return compare(file.path, before, after);
}

const THRESHOLD_FILES =
  /(?:^|\/)(?:(?:vitest|jest)\.config\.[^/]*|bunfig\.toml|\.nycrc(?:\.json)?|\.c8rc(?:\.json)?)$/;

function compareConfig(file: ChangedFile): Finding[] {
  if (THRESHOLD_FILES.test(file.path)) {
    return file.before === null || file.after === null
      ? [needsPerson(file.path, 'This file sets what the tests cover, and it came or went.')]
      : compareThresholds(file.path, file.before, file.after);
  }
  const isNew = file.before === null;
  if (/(?:^|\/)tsconfig[^/]*\.json$/.test(file.path)) {
    return isNew ? [] : compareJson(file, compareTsconfig);
  }
  if (/(?:^|\/)\.?biome\.jsonc?$/.test(file.path)) {
    return isNew
      ? [needsPerson(file.path, 'A new lint config can override the one above it.')]
      : compareJson(file, compareBiome);
  }
  if (/(?:^|\/)package\.json$/.test(file.path)) {
    return isNew
      ? compareJson({ ...file, before: '{}' }, compareNewPackage)
      : compareJson(file, comparePackage);
  }
  if (isNew && file.path === 'npm-shrinkwrap.json') {
    return [needsPerson(file.path, 'npm installs from this file instead of package-lock.json.')];
  }
  return [];
}

export function compareConfigs(files: ChangedFile[], config: GuardConfig): Finding[] {
  // A renamed file is one that went and one that came, so its old place counts too.
  const places = files.flatMap((file) =>
    file.previousPath === undefined
      ? [file]
      : [
          { path: file.previousPath, before: file.before, after: null },
          { path: file.path, before: null, after: file.after },
        ],
  );
  return places.flatMap((file) => {
    if (file.path.includes('\uFFFD')) {
      return [needsPerson(file.path, "Its name isn't valid UTF-8, so the guard can't read it.")];
    }
    return config.protected.some((glob) => matchesGlob(file.path, glob))
      ? [needsPerson(file.path, 'This file is part of the checks.')]
      : compareConfig(file);
  });
}
