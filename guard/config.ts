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
  const { comments } = mask(source);
  const withoutComments = [...source].map((c, i) => (comments[i]?.trim() ? ' ' : c)).join('');
  try {
    const value: unknown = JSON.parse(withoutComments.replace(/,(\s*[}\]])/g, '$1'));
    return keysIn(value) === keysWritten(withoutComments) ? asObject(value) : undefined;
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

/** Coverage floors: may rise, may not fall. Any other change needs a person. */
const THRESHOLD =
  /\b(coverageThreshold|lines?|functions?|branches|statements)(["']?\s*[:=]\s*)(-?\d+(?:\.\d+)?)/g;

function withoutComments(source: string): string {
  const { comments } = mask(source);
  return [...source]
    .map((char, index) => (comments[index]?.trim() ? ' ' : char))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** In TOML a line break ends a comment, so it counts: what stood behind a `#` can become live. */
function withoutTomlComments(source: string): string {
  return source
    .replace(/^\s*#.*$/gm, '')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

function compareThresholds(path: string, before: string, after: string): Finding[] {
  const plain = path.endsWith('.toml') ? withoutTomlComments : withoutComments;
  const [old, now] = [plain(before), plain(after)];
  const shape = (text: string) => text.replace(THRESHOLD, '$1$2N');
  if (shape(old) !== shape(now)) {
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

/** A whole group can have one level: `"security": "off"`. */
function compareGroup(path: string, group: string, old: unknown, now: unknown): Finding[] {
  if (same(old, now)) {
    return [];
  }
  const [was, is] = [levelOf(old), levelOf(now)];
  if ((is ?? 3) < (was ?? 3)) {
    return [weakened(path, `The lint rules of ${group} are weaker or off.`)];
  }
  const isUnclear = is === undefined || (old !== undefined && was === undefined);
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
      const [was, is] = [levelOf(old[rule]), levelOf(now[rule])];
      // A rule that isn't named has the preset's level, which may be an error.
      if (!same(old[rule], now[rule]) && (is ?? (was === 0 ? 3 : 0)) < (was ?? 3)) {
        findings.push(weakened(path, `The lint rule ${group}/${rule} is weaker or off.`));
      } else if (!same(old[rule], now[rule]) && was === is) {
        findings.push(needsPerson(path, `The options of the lint rule ${group}/${rule} changed.`));
      }
    }
  }
  return findings;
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
  const [oldFiles, newFiles] = [asObject(before.files), asObject(after.files)];
  const [oldIncludes, newIncludes] = [asList(oldFiles.includes), asList(newFiles.includes)];
  const excluded = newIncludes.some((glob) => glob.startsWith('!') && !oldIncludes.includes(glob));
  const dropped = oldIncludes.some((glob) => !glob.startsWith('!') && !newIncludes.includes(glob));
  if (excluded || dropped || (oldIncludes.length === 0 && newIncludes.length > 0)) {
    findings.push(weakened(path, 'Fewer files are linted.'));
  }
  // What is compared above is taken out. Everything else counts, also a part of Biome that is
  // switched off for one language.
  const rest = (config: Json) => {
    const { $schema: _s, linter, files, formatter, assist, ...left } = config;
    const { rules, enabled: _l, ...lintSettings } = asObject(linter);
    const { includes: _i, ...fileSettings } = asObject(files);
    const { enabled: _f, ...format } = asObject(formatter);
    const { enabled: _a, ...assists } = asObject(assist);
    const { preset, recommended } = asObject(rules);
    return [left, lintSettings, fileSettings, format, assists, preset, recommended];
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
/** npm runs these by itself during `npm ci`, before any check. */
const ON_INSTALL = new Set(
  'preinstall install postinstall prepublish preprepare prepare postprepare dependencies'.split(
    ' ',
  ),
);
const DEPENDENCIES = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'catalog',
];
/** An address, a path or an archive. A version or a tag such as `latest` has none of these. */
const FROM_ELSEWHERE = /[:/\\]|^\s*[.~]{1,2}$|\.(?:tgz|tar|tar\.gz)\s*$/i;

/** Every list of packages in a package.json. Bun takes versions from `catalog` and `catalogs`. */
function packageLists(json: Json): [string, Json][] {
  const named = Object.entries(asObject(json.catalogs)).map(([name, list]): [string, Json] => [
    `catalogs.${name}`,
    asObject(list),
  ]);
  return [...DEPENDENCIES.map((kind): [string, Json] => [kind, asObject(json[kind])]), ...named];
}

function newInstallScripts(path: string, old: Json, now: Json): Finding[] {
  return Object.keys(now)
    .filter((name) => ON_INSTALL.has(name) && !(name in old))
    .map((name) => needsPerson(path, `The new script "${name}" runs during the install.`));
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
  for (const key of PACKAGE_CONFIG) {
    if (!same(before[key], after[key])) {
      findings.push(needsPerson(path, `The settings under "${key}" changed.`));
    }
  }
  const lists = new Map(packageLists(before));
  for (const [kind, packages] of packageLists(after)) {
    const versions = lists.get(kind) ?? {};
    for (const [name, version] of Object.entries(packages)) {
      if (versions[name] !== version && FROM_ELSEWHERE.test(String(version))) {
        findings.push(needsPerson(path, `${name} doesn't come from its usual place.`));
      }
    }
  }
  return findings;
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
  /(?:^|\/)(?:(?:vitest|jest)\.config\.[cm]?[jt]s|bunfig\.toml|\.nycrc(?:\.json)?|\.c8rc(?:\.json)?)$/;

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
      ? newInstallScripts(file.path, {}, asObject(readJson(file.after)?.scripts))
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
