// Runs the real script on a scratch repo, because it reads what is staged.
// Every value is made at run time: a long one written out here would be refused.
// `npm run test:secrets` runs these. They are slow, so the hook and CI don't.
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const SCRIPT = join(ROOT, 'scripts/hooks/check-secrets.sh');

let repo = '';

function inRepo(cmd: string[], env: Record<string, string> = {}) {
  const [program = '', ...args] = cmd;
  const { status, stdout, stderr } = spawnSync(program, args, {
    cwd: repo,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  return { exitCode: status, output: `${stdout}${stderr}` };
}

function stage(file: string, text: string | Uint8Array) {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
  expect(inRepo(['git', 'add', '-f', file]).exitCode).toBe(0);
}

const scan = (...files: string[]) => inRepo(['bash', SCRIPT, ...files]);

function scanText(text: string, file = 'config.ts') {
  stage(file, text);
  return scan(file);
}

// One scan for many texts: the names of the files it found something in.
function refused(texts: string[]) {
  const files = everyFile(texts);
  for (const [i, text] of texts.entries()) {
    writeFileSync(join(repo, `case-${i}.txt`), text);
  }
  expect(inRepo(['git', 'add', '-f', ...files]).exitCode).toBe(0);
  const { output } = scan(...files);
  return files.filter((file) => output.includes(`in ${file}:`));
}

const everyFile = (texts: string[]) => texts.map((_, i) => `case-${i}.txt`);

const value = (length: number) => 'aB3_x-9Q'.repeat(20).slice(0, length);

const DIGITS = '0123456789';
const CAPITALS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LETTERS = CAPITALS + CAPITALS.toLowerCase();

function random(length: number, alphabet = LETTERS + DIGITS) {
  return Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join('');
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'check-secrets-'));
  expect(inRepo(['git', 'init', '-q']).exitCode).toBe(0);
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('a long value next to token, secret or key', () => {
  test('the eight forms, with a made-up value', () => {
    const next = (v: string) => `const X_TOKEN =\n  "${v}";\n`;
    const forms = [
      (v: string) => `const X_TOKEN = "${v}";\n`,
      next,
      (v: string) => `const t = process.env.X_TOKEN ?? "${v}";\n`,
      (v: string) => `const t =\n  process.env.X_TOKEN ??\n  "${v}";\n`,
      (v: string) => `{ "token": "${v}" }\n`,
      (v: string) => `api_token: ${v}\n`,
      (v: string) => `API_TOKEN=${v}\n`,
    ];
    const texts = [
      next(random(53)),
      ...forms.map((form) => form(random(40))),
      ...forms.map((form) => form(value(40))),
    ];
    expect(refused(texts)).toEqual(everyFile(texts));
  });

  test('on the line where Biome has put it', () => {
    const line = `export const CLOUDFLARE_API_TOKEN = "${random(53)}";\n`;
    writeFileSync(join(repo, 'a.ts'), line);
    const biome = join(ROOT, 'node_modules/.bin/biome');
    writeFileSync(join(repo, 'biome.json'), '{ "root": true }');
    expect(inRepo([biome, 'format', '--write', 'a.ts']).exitCode).toBe(0);
    const formatted = readFileSync(join(repo, 'a.ts'), 'utf8');
    expect(formatted).toContain('TOKEN =\n');
    expect(scanText(formatted).exitCode).toBe(1);
  });

  test("39 characters pass, 40 and more don't", () => {
    const quotes = ['"', "'", '`'];
    const lines = (length: number) => [
      ...quotes.map((q) => `const token = ${q}${value(length)}${q};`),
      `API_TOKEN=${value(length)}`,
      `API_TOKEN=${value(length)} # mine`,
      `api_token: ${value(length)}`,
    ];
    const long = [40, 41, 120].flatMap(lines);
    expect(refused([...long, ...lines(39)])).toEqual(everyFile(long));
  });

  test('token, secret and key count in three spellings', () => {
    const lines = ['token', 'secret', 'key']
      .flatMap((w) => [w, w.charAt(0).toUpperCase() + w.slice(1), w.toUpperCase()])
      .map((word) => `${word}="${value(40)}"`);
    expect(refused(lines)).toEqual(everyFile(lines));
  });

  test('the word may be up to 30 characters before the value', () => {
    const line = (gap: number) => `key${' '.repeat(gap)}"${value(40)}"`;
    expect(refused([line(30), line(31)])).toEqual(['case-0.txt']);
  });
});

test('every provider that the old list of patterns had', () => {
  const values = [
    `sk-ant-${random(20)}`,
    ...['proj', 'svcacct', 'admin'].map((kind) => `sk-${kind}-${random(20)}`),
    ...['sk_test', 'sk_live', 'rk_test', 'rk_live'].map((kind) => `${kind}_${random(16)}`),
    `whsec_${random(24)}`,
    `AKIA${random(16, CAPITALS + DIGITS)}`,
    ...[...'pousr'].map((kind) => `gh${kind}_${random(36)}`),
    `ghp_${'ab'.repeat(18)}`,
    `github_pat_${random(60)}`,
    ...[...'abposr'].map((kind) => `xox${kind}-${random(10)}`),
    `AIza${random(35)}`,
    `re_${random(8)}_${random(16)}`,
    `npm_${random(36)}`,
    ...['', 'RSA '].map((kind) => `-----BEGIN ${kind}PRIVATE KEY-----`),
  ];
  // In quotes and in ordinary text, where nothing marks the end of the value.
  const texts = values.flatMap((made) => [
    `const x = "${made}";\n`,
    `The one to use is ${made}.\n`,
    `<script src="https://maps.example.com/js?key=${made}&callback=init">\n`,
    `curl -u ${made}: https://api.example.com/v1/charges\n`,
    `[${made}](x)\n`,
    `See ${made}, for one\n`,
    `MY_${made}/\n`,
  ]);
  expect(refused(texts)).toEqual(everyFile(texts));
});

describe('nothing gets around it', () => {
  const line = () => `const token = "${random(40)}";`;

  test('a value that is staged and gone from the working copy', () => {
    stage('config.ts', line());
    writeFileSync(join(repo, 'config.ts'), '');
    expect(scan('config.ts').exitCode).toBe(1);
    rmSync(join(repo, 'config.ts'));
    expect(scan('config.ts').exitCode).toBe(1);
  });

  test('a gitleaks:allow comment, and a .gitleaksignore file', () => {
    expect(scanText(`${line()} // gitleaks:allow\n`).exitCode).toBe(1);
    const rule = 'long-value-beside-a-secret-word';
    stage(
      '.gitleaksignore',
      `config.ts:${rule}:1\n2/config.ts:${rule}:1\nstaged/2/config.ts:${rule}:1\n`,
    );
    stage('config.ts', line());
    expect(scan('.gitleaksignore', 'config.ts').exitCode).toBe(1);
  });

  test("a name with spaces, text that isn't UTF-8, and an SVG", () => {
    expect(scanText(line(), 'my notes/a b.md').output).toContain('in my notes/a b.md:1 (');
    stage('latin1.txt', Buffer.from(`caf\xe9\n${line()}\n`, 'latin1'));
    expect(scan('latin1.txt').output).toContain('in latin1.txt:2 (');
    expect(scanText(line(), 'a.svg').output).toContain('in a.svg:1 (');
  });

  test('an SVG beside a file with the name of its copy', () => {
    stage('a.svg', line());
    stage('a.svg.txt', 'clean\n');
    const { output } = scan('a.svg', 'a.svg.txt');
    expect(output).toContain('in a.svg:1 (');
    stage('a.svg', 'clean\n');
    stage('a.svg.txt', line());
    expect(scan('a.svg', 'a.svg.txt').output).toContain('in a.svg.txt:1 (');
  });

  test('a scan that is started in a subfolder', () => {
    stage('app/config.ts', line());
    const { exitCode } = inRepo(['bash', '-c', 'cd app && bash "$0" app/config.ts', SCRIPT]);
    expect(exitCode).toBe(1);
  });

  test('a name that Git would read as a pattern', () => {
    writeFileSync(join(repo, ':x.ts'), line());
    expect(inRepo(['git', '--literal-pathspecs', 'add', ':x.ts']).exitCode).toBe(0);
    expect(scan(':x.ts').output).toContain('in :x.ts:1 (');
  });

  test('an .env file, whatever is in it, but not its template', () => {
    expect(scanText('A=1', '.env').exitCode).toBe(1);
    expect(scanText('A=1', 'app/.env.local').exitCode).toBe(1);
    for (const template of ['example', 'sample', 'template', 'local.example']) {
      expect(scanText('A=1', `.env.${template}`).exitCode).toBe(0);
      expect(scanText(line(), `.env.${template}`).exitCode).toBe(1);
    }
  });
});

test('the output has file, line and rule, never the value', () => {
  const made = random(40);
  const { output } = scanText(`one\ntwo\ntoken = "${made}"\n`);
  expect(output).toContain('SECRET DETECTED in config.ts:3 (long-value-beside-a-secret-word)');
  expect(output).not.toContain(made);
});

describe('what passes', () => {
  test('no file at all', () => {
    expect(scan()).toEqual({ exitCode: 0, output: '' });
  });

  test('a placeholder, a long value without the word, and a path', () => {
    const placeholder = 'const key = "sk_test_123";';
    const passes = [placeholder, `const id = "${value(40)}";`, `key = "${value(40)}/a.png"`];
    expect(refused(passes)).toEqual([]);
    expect(scanText(placeholder)).toEqual({ exitCode: 0, output: '' });
  });

  test('a lockfile, and a file that the commit deletes', () => {
    const line = `token = "${value(40)}"`;
    // Not package-lock.json: Gitleaks skips that one by itself.
    for (const lockfile of ['bun.lock', 'my-lock.json', 'my-lock.yaml', 'bun.lockb']) {
      expect(scanText(line, lockfile).exitCode).toBe(0);
    }
    stage('gone.ts', line);
    inRepo(['git', 'rm', '-q', '-f', 'gone.ts']);
    expect(scan('gone.ts').exitCode).toBe(0);
  });

  // Its commit is one of this repo, so a scan that read it would see the token.
  test('a submodule', () => {
    stage('config.ts', `token = "${value(40)}"`);
    const who = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'];
    expect(inRepo(['git', ...who, 'commit', '-q', '-m', 'one']).exitCode).toBe(0);
    const id = inRepo(['git', 'rev-parse', 'HEAD']).output.trim();
    const add = ['git', 'update-index', '--add', '--cacheinfo', `160000,${id},module`];
    expect(inRepo(add).exitCode).toBe(0);
    expect(scan('module')).toEqual({ exitCode: 0, output: '' });
  });
});

test('no copy of a staged file is left behind', () => {
  const temporary = join(repo, 'temporary');
  mkdirSync(temporary);
  for (const text of ['clean', `token = "${value(40)}"`]) {
    stage('config.ts', text);
    inRepo(['bash', SCRIPT, 'config.ts'], { TMPDIR: temporary });
    expect(readdirSync(temporary)).toEqual([]);
  }
});

// A copy of this repo may take the package.json scripts and not this file.
test('npm run test:secrets fails where these tests are missing', () => {
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'package.json'), readFileSync(join(ROOT, 'package.json')));
  symlinkSync(join(ROOT, 'node_modules'), join(repo, 'node_modules'));
  const passing = "import { test } from 'vitest';\ntest('other', () => {});\n";
  writeFileSync(join(repo, 'src/a.test.ts'), passing);
  expect(inRepo(['npm', 'run', 'test']).exitCode).toBe(0);
  const { exitCode, output } = inRepo(['npm', 'run', 'test:secrets']);
  expect(output).toContain('No test files found');
  expect(exitCode).toBe(1);
});

// With a copy of the script, which reads the .gitleaks.toml of the repo it is in.
describe('an exception in .gitleaks.toml', () => {
  const COPY = 'scripts/hooks/check-secrets.sh';
  const RULES = readFileSync(join(ROOT, '.gitleaks.toml'), 'utf8');
  const FILE = 'config/model.json';
  const LONG = 'long-value-beside-a-secret-word';
  const model = (made: string) => `{ "tokenizer": "${made}" }\n`;

  // The example that .gitleaks.toml has in comments, with our own value in it.
  function allow(made: string, rules = [LONG]) {
    const example = RULES.slice(RULES.indexOf('# [[allowlists]]')).replace(/^# /gm, '');
    const exception = example
      .replace(/^targetRules = .*$/m, `targetRules = ${JSON.stringify(rules)}`)
      .replace(/\^[0-9a-f]{40}\$/, `^${made}$`);
    expect(exception).toContain(`^${made}$`);
    mkdirSync(join(repo, dirname(COPY)), { recursive: true });
    writeFileSync(join(repo, COPY), readFileSync(SCRIPT));
    writeFileSync(join(repo, '.gitleaks.toml'), `${RULES}\n${exception}`);
  }

  function scanModel(text: string, file = FILE) {
    stage(file, text);
    return inRepo(['bash', COPY, file]);
  }

  test('lets its value through in its file', () => {
    expect(scanText(model(value(40)), FILE).exitCode).toBe(1);
    allow(value(40));
    expect(scanModel(model(value(40)))).toEqual({ exitCode: 0, output: '' });
  });

  test('but not in another file', () => {
    allow(value(40));
    expect(scanModel(model(value(40)), 'config/other.json').exitCode).toBe(1);
    expect(scanModel(model(value(40)), 'config/model.json.txt').exitCode).toBe(1);
  });

  test('not one character longer', () => {
    allow(value(40));
    expect(scanModel(model(`${value(40)}x`)).exitCode).toBe(1);
    expect(scanModel(model(`x${value(40)}`)).exitCode).toBe(1);
  });

  test('and no second token beside it', () => {
    allow(value(40));
    const { exitCode, output } = scanModel(`${model(value(40))}{ "token": "${random(40)}" }\n`);
    expect(output).toContain(`in ${FILE}:2 (`);
    expect(exitCode).toBe(1);
    expect(scanModel(`{ "tokenizer": "${value(40)}", "token": "${random(40)}" }`).exitCode).toBe(1);
    expect(scanModel(`${model(value(40))}sk_live_${random(24)}\n`).exitCode).toBe(1);
  });

  test('needs both rules for a value that two rules find', () => {
    // Fixed, because Gitleaks' own rule lets a value through that isn't mixed enough.
    const hash = ['9f86d081884c7d659a2f', 'eaa0c55ad015a3bf4f1b'].join('');
    allow(hash);
    expect(scanModel(model(hash)).output).toContain(`in ${FILE}:1 (generic-api-key)`);
    allow(hash, [LONG, 'generic-api-key']);
    expect(scanModel(model(hash))).toEqual({ exitCode: 0, output: '' });
  });

  test("stops the scan when it names a rule that isn't there", () => {
    allow(value(40), ['no-such-rule']);
    const { exitCode, output } = scanModel(model(value(40)));
    expect(output).toMatch(/^SECRETS SCAN FAILED: .*no-such-rule.*\n$/);
    expect(exitCode).toBe(2);
  });
});

// It never passes without a scan: exit 2, and one line that says why.
describe("when it can't scan", () => {
  const cache = () => join(repo, 'cache');

  function program(file: string, text: string) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `#!/usr/bin/env bash\n${text}\n`);
    chmodSync(file, 0o755);
  }

  // Programs of our own first in PATH, and an empty cache.
  function scanWith(programs: Record<string, string>, path = process.env.PATH) {
    for (const [name, text] of Object.entries(programs)) {
      program(join(repo, 'bin', name), text);
    }
    stage('config.ts', 'const a = 1;\n');
    return inRepo(['bash', SCRIPT, 'config.ts'], {
      PATH: `${join(repo, 'bin')}:${path}`,
      XDG_CACHE_HOME: cache(),
    });
  }

  function expectFailure({ exitCode, output }: ReturnType<typeof scan>, why: string) {
    expect(output).toMatch(/^SECRETS SCAN FAILED: .*\n$/);
    expect(output).toContain(why);
    expect(exitCode).toBe(2);
  }

  test('no Gitleaks and no network', () => {
    expectFailure(scanWith({ curl: 'exit 6' }), "couldn't be downloaded");
  });

  test('a wrong checksum, and nothing of it is kept', () => {
    const other = 'while [ "$1" != -o ]; do shift; done; echo other >"$2"';
    expectFailure(scanWith({ curl: other }), 'wrong checksum');
    const cached = readdirSync(cache(), { recursive: true }).join(' ');
    expect(cached).not.toMatch(/part|\/gitleaks/);
  });

  const system = (name: string, cpu: string) => `[ "$1" = -s ] && echo ${name} || echo ${cpu}`;

  test.each([
    ['Linux', 'x86_64', 'linux_x64.tar.gz'],
    ['Linux', 'aarch64', 'linux_arm64.tar.gz'],
    ['Linux', 'arm64', 'linux_arm64.tar.gz'],
    ['Darwin', 'x86_64', 'darwin_x64.tar.gz'],
    ['Darwin', 'arm64', 'darwin_arm64.tar.gz'],
    ['MINGW64_NT-10.0-26100', 'x86_64', 'windows_x64.zip'],
    ['MINGW64_NT-10.0-26100', 'arm64', 'windows_arm64.zip'],
    ['MINGW64_NT-10.0-26100', 'aarch64', 'windows_arm64.zip'],
    ['MSYS_NT-10.0-26100', 'x86_64', 'windows_x64.zip'],
    ['CYGWIN_NT-10.0-26100', 'x86_64', 'windows_x64.zip'],
  ])('%s on %s asks for its own file', (name, cpu, file) => {
    const curl = `for url; do :; done; echo "$url" >"${join(repo, 'asked')}"; exit 6`;
    expectFailure(scanWith({ uname: system(name, cpu), curl }), "couldn't be downloaded");
    const asked = readFileSync(join(repo, 'asked'), 'utf8');
    expect(asked).toMatch(
      new RegExp(`/v([0-9.]+)/gitleaks_\\1_${file.replaceAll('.', '\\.')}\\n$`),
    );
  });

  // No network: curl brings a made-up program, and the checksum is said to be right.
  test.each([
    ['Linux', 'x86_64', 'linux_x64', 'gitleaks'],
    ['MINGW64_NT-10.0-26100', 'x86_64', 'windows_x64', 'gitleaks.exe'],
  ])('on %s the download is kept with its licence, and used again', (name, cpu, folder, exe) => {
    const made = join(repo, 'made');
    program(join(made, exe), ': >report');
    writeFileSync(join(made, 'LICENSE'), 'MIT');
    expect(inRepo(['tar', '-czf', 'download', '-C', made, exe, 'LICENSE']).exitCode).toBe(0);
    // Only unzip opens the Windows file, so a tar that tries has to fail.
    if (exe.endsWith('.exe')) writeFileSync(join(repo, 'download'), 'a zip');
    const text = readFileSync(SCRIPT, 'utf8');
    const sum = new RegExp(`platform=${folder} sum=([0-9a-f]{64})`).exec(text)?.[1];
    const programs = {
      uname: system(name, cpu),
      curl: `while [ "$1" != -o ]; do shift; done; cp "${repo}/download" "$2"`,
      sha256sum: `echo "${sum}  $1"`,
      unzip: `while [ "$1" != -d ]; do shift; done; cp "${made}"/* "$2"`,
    };
    expect(scanWith(programs)).toEqual({ exitCode: 0, output: '' });
    const [version = ''] = readdirSync(join(cache(), 'gitleaks'));
    const kept = readdirSync(join(cache(), 'gitleaks', version, folder));
    expect(kept.sort()).toEqual(['LICENSE', exe]);
    expect(scanWith({ ...programs, curl: 'exit 6' })).toEqual({ exitCode: 0, output: '' });
  });

  test("a download with the right checksum that can't be unpacked", () => {
    const sum = /platform=linux_x64 sum=([0-9a-f]{64})/.exec(readFileSync(SCRIPT, 'utf8'))?.[1];
    const programs = {
      uname: system('Linux', 'x86_64'),
      curl: 'while [ "$1" != -o ]; do shift; done; echo other >"$2"',
      sha256sum: `echo "${sum}  $1"`,
    };
    expectFailure(scanWith(programs), "couldn't unpack");
  });

  // As on a Mac: PATH has only the programs named here.
  test('without sha256sum, shasum takes the checksum', () => {
    const tools = join(repo, 'tools');
    mkdirSync(tools);
    for (const tool of ['bash', 'cut', 'dirname', 'git', 'mkdir', 'mktemp', 'rm']) {
      const path = inRepo(['bash', '-c', `command -v ${tool}`]).output.trim();
      symlinkSync(path, join(tools, tool));
    }
    const programs = {
      uname: system('Darwin', 'arm64'),
      curl: 'while [ "$1" != -o ]; do shift; done; echo other >"$2"',
      shasum: 'echo "$1$2-by-shasum  $3"',
    };
    expectFailure(scanWith(programs, tools), 'got -a256-by-shasum)');
  });

  test('a system without a pinned download', () => {
    expectFailure(scanWith({ uname: 'echo Plan9' }), 'Plan9');
  });

  test("a cache that can't be written", () => {
    writeFileSync(cache(), 'a file');
    expectFailure(scanWith({ curl: 'exit 6' }), "can't write");
  });

  test.each([
    ['ends with an error', 'echo broke; exit 1', 'exit 1: broke'],
    ['ends with an error and says nothing', ': >report; exit 1', 'exit 1: it gave no reason'],
    ['is killed', ': >report; kill -9 $$', 'exit 137: it gave no reason'],
    ['does nothing', '', 'left no report'],
    ['ends as if it found something and leaves no report', 'exit 10', 'left no report'],
    ['logs an error and ends with 0', 'echo broke >&2', 'exit 0: broke'],
  ])('a Gitleaks that %s', (_, text, why) => {
    const version = /^VERSION=(.+)$/m.exec(readFileSync(SCRIPT, 'utf8'))?.[1];
    for (const system of ['linux', 'darwin']) {
      for (const cpu of ['x64', 'arm64']) {
        const folder = `gitleaks/${version}/${system}_${cpu}`;
        program(join(cache(), folder, 'gitleaks'), text);
      }
    }
    expectFailure(scanWith({ curl: 'exit 6' }), why);
  });

  test('no .gitleaks.toml', () => {
    const copy = join(repo, 'scripts/hooks/check-secrets.sh');
    mkdirSync(dirname(copy), { recursive: true });
    writeFileSync(copy, readFileSync(SCRIPT));
    stage('config.ts', 'const a = 1;\n');
    expectFailure(inRepo(['bash', copy, 'config.ts']), '.gitleaks.toml');
  });

  test('a staged file whose blob is damaged or gone', () => {
    stage('config.ts', 'const a = 1;\n');
    const id = inRepo(['git', 'rev-parse', ':config.ts']).output.trim();
    const blob = join(repo, '.git/objects', id.slice(0, 2), id.slice(2));
    chmodSync(blob, 0o644);
    writeFileSync(blob, 'damaged');
    expectFailure(scan('config.ts'), "couldn't read the staged config.ts");
    rmSync(blob);
    expectFailure(scan('config.ts'), "couldn't read the staged config.ts");
  });

  test("an index that can't be read", () => {
    stage('config.ts', 'const a = 1;\n');
    writeFileSync(join(repo, '.git/index'), 'damaged');
    expectFailure(scan('config.ts'), "couldn't read the index");
  });

  test("a folder that isn't a Git repo", () => {
    rmSync(join(repo, '.git'), { recursive: true });
    writeFileSync(join(repo, 'config.ts'), 'const a = 1;\n');
    expectFailure(scan('config.ts'), "isn't a Git repo");
  });
});
