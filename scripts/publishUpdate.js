#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Publishes the committed JavaScript as an update of the newest store builds (docs/updates.md).
//
//   yarn ota "<what changed, for the update's page>" [production|preview] [--platform android|ios|all] [--dry-run]
//
// Targets: the newest `updates.builds` runtimes (package.json) among the channel's finished
// builds. A build on this commit's runtime takes the update as it is. An older one takes it when
// it can run it: the same native libraries (package.json `dependencies` and `expo`) and an app
// version not below `updates.oldestBuild`; its update is bundled with that build's native side
// put back in the tree for the time of the upload, so plugins/runtimeVersion.js gives the
// build's runtime, and this commit's JavaScript. A build whose JavaScript did not change since
// its last update (or since the build) is left alone. Refuses a tree with changes; runs the
// checks first. --dry-run says what it would do, putting each older native side back and
// checking its runtime, without publishing.
// @ts-check
const { execFileSync, spawnSync } = require('node:child_process');
const { readFileSync, rmSync } = require('node:fs');
const path = require('node:path');

/** What plugins/runtimeVersion.js hashes, with package.json; a module's TypeScript is not native. */
const NATIVE = ['package.json', 'app.config.ts', 'eas/pins.env', 'eas/build-core.sh',
  'scripts/build-installer-core.sh', 'scripts/build-installer-core-ios.sh', 'plugins', 'assets', 'modules'];

/** @param {string} file A path from the project folder. */
const isNative = file =>
  NATIVE.some(entry => file === entry || file.startsWith(`${entry}/`)) &&
  !(file.startsWith('modules/') && file.endsWith('.ts'));

const PLATFORMS = /** @type {const} */ (['android', 'ios']);

/** @param {string} file @param {'android' | 'ios'} platform */
const isNativeFor = (file, platform) => {
  const other = platform === 'ios' ? 'android' : 'ios';
  return isNative(file) && !new RegExp(`^modules/[^/]+/${other}(?:/|$)`).test(file);
};

/** @param {{ platforms?: unknown }} update @param {'android' | 'ios'} platform */
const hasPlatform = (update, platform) =>
  !update.platforms || String(update.platforms).split(',').map(s => s.trim()).includes(platform);

/** @param {string[]} args @returns {('android' | 'ios')[]} */
function parsePlatforms(args) {
  /** @type {string | undefined} */
  let raw;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--platform') {
      raw = args[++i];
      if (!raw) throw new Error('missing platform after --platform (android, ios, all)');
    } else if (a?.startsWith('--platform=')) {
      raw = a.slice('--platform='.length);
    }
  }
  if (!raw || raw === 'all') return [...PLATFORMS];
  if (raw === 'android' || raw === 'ios') return [raw];
  throw new Error(`unknown platform ${raw} (expected android, ios, all)`);
}

const DEFAULT_BUILDS_URL = 'https://github.com/NBTFoundry/mobile-app/releases/download/store-builds/builds.json';

/** Files no update carries: the native side, and what never reaches the bundle. */
const NOT_BUNDLED =
  /^(docs|tests|store|scripts|eas|release|LICENSES|\.claude|\.github)\/|\.(md|license)$|^(eas\.json|jest\.config\.cjs|eslint\.config\.mjs|yarn\.lock|\.gitignore|\.gitattributes|\.yarnrc\.yml|android-release-cert\.sha256|android-play-upload-cert\.sha256)$/;

/** @param {string[]} files Changed files. @returns {string[]} Those an update carries. */
const bundled = files => files.filter(file => !isNative(file) && !NOT_BUNDLED.test(file));

/** The first JSON value in eas-cli's output (it may print text after it). @param {string} text */
function leadingJson(text) {
  const start = text.search(/[[{]/);
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = Math.max(start, 0); start >= 0 && i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  throw new Error('no JSON in eas-cli output');
}

/** @param {string} a @param {string} b Versions "x.y.z". @returns {boolean} a < b */
function versionBelow(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
}

/**
 * @typedef {{ runtime: string, version: string, code: string, commit: string, created: string }} Build
 * @param {any[]} list eas-cli build:list --json
 * @param {number} count
 * @returns {Build[]} The newest build of each of the newest `count` runtimes, newest first.
 */
function newestBuilds(list, count) {
  /** @type {Build[]} */
  const builds = list
    .map(b => ({
      runtime: b.runtimeVersion ?? b.runtime?.version ?? '',
      version: b.appVersion ?? '',
      code: String(b.appBuildVersion ?? ''),
      commit: b.gitCommitHash ?? '',
      created: b.createdAt ?? '',
    }))
    .filter(b => b.runtime && b.version)
    .sort((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : 0));
  /** @type {Build[]} */
  const picked = [];
  for (const build of builds) {
    if (picked.length < count && !picked.some(p => p.runtime === build.runtime)) picked.push(build);
  }
  return picked;
}

/**
 * @param {any} doc Parsed store-builds ledger (`builds.json`).
 * @param {'android' | 'ios'} platform
 * @param {string} channel
 */
function ledgerBuilds(doc, platform, channel) {
  if (!doc || typeof doc !== 'object' || doc.schema !== 1 || !Array.isArray(doc.builds)) {
    throw new Error('store builds ledger must be schema 1 with a builds array');
  }
  return doc.builds
    .filter((/** @type {any} */ b) => b && b.platform === platform && b.channel === channel)
    .map((/** @type {any} */ b) => ({
      appBuildVersion: String(b.build ?? ''),
      appVersion: String(b.version ?? ''),
      runtimeVersion: String(b.runtime ?? ''),
      gitCommitHash: String(b.commit ?? ''),
      createdAt: String(b.created ?? ''),
    }));
}

/** @param {string[]} args */
function parseOptions(args) {
  let dryRun = false;
  /** @type {string | undefined} */
  let buildsFile;
  /** @type {'github' | 'eas'} */
  let source = 'github';
  /** @type {string[]} */
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a) continue;
    if (a === '--dry-run') { dryRun = true; continue; }
    if (a === '--platform') { i++; continue; }
    if (a.startsWith('--platform=')) continue;
    if (a === '--builds-file') {
      buildsFile = args[++i];
      if (!buildsFile) throw new Error('missing path after --builds-file');
      continue;
    }
    if (a.startsWith('--builds-file=')) {
      buildsFile = a.slice('--builds-file='.length);
      if (!buildsFile) throw new Error('missing path after --builds-file=');
      continue;
    }
    if (a === '--source' || a.startsWith('--source=')) {
      const value = a === '--source' ? args[++i] : a.slice('--source='.length);
      if (value !== 'github' && value !== 'eas') throw new Error(`unknown source ${value} (expected github, eas)`);
      source = value;
      continue;
    }
    positional.push(a);
  }
  return { dryRun, buildsFile, source, platforms: parsePlatforms(args), positional };
}

module.exports = {
  DEFAULT_BUILDS_URL, PLATFORMS, isNative, isNativeFor, hasPlatform,
  parsePlatforms, parseOptions, bundled, leadingJson, versionBelow, newestBuilds, ledgerBuilds,
};

if (require.main === module) {
  main().catch(error => {
    console.error(`publish-update: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}

async function main() {
  const root = path.dirname(require.resolve('../package.json'));
  process.chdir(root);
  /** @param {string} text @returns {never} */
  const fail = text => {
    console.error(`publish-update: ${text}`);
    process.exit(1);
  };
  let opts;
  try {
    opts = parseOptions(process.argv.slice(2));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const { dryRun, buildsFile, source, platforms, positional } = opts;
  const [message, channel = 'production'] = positional;
  if (!message) fail('say what changed: yarn ota "<message>" [production|preview] [--platform android|ios|all] [--builds-file <path>] [--source github|eas] [--dry-run]');
  if (channel !== 'production' && channel !== 'preview') fail(`unknown channel ${channel}`);

  /** @param {string[]} a */
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 << 20 }).trim();
  /** @param {string[]} a */
  const eas = (...a) => {
    const run = spawnSync('npx', ['eas-cli', ...a, '--json', ...(a[0] === 'update:view' ? [] : ['--non-interactive'])], { encoding: 'utf8', maxBuffer: 64 << 20 });
    if (run.status !== 0) fail(`eas-cli ${a[0]} failed:\n${run.stderr}${run.stdout}`);
    return leadingJson(run.stdout);
  };
  /** @param {'android' | 'ios'} platform */
  const runtimeHere = platform =>
    execFileSync('node', ['-e', 'console.log(require("./plugins/runtimeVersion").runtimeVersion(process.cwd(), process.argv[1]))', platform], { encoding: 'utf8' }).trim();
  /** @param {string} rev @returns {string[]} */
  const nativeAt = rev => git('ls-tree', '-r', '--name-only', rev, '--', ...NATIVE).split('\n').filter(f => f && isNative(f));
  /** @param {string} rev */
  const known = rev => !!rev && spawnSync('git', ['cat-file', '-e', `${rev}^{commit}`]).status === 0;
  /** @param {string} file */
  const dependenciesAt = file => {
    const pkg = JSON.parse(file);
    return JSON.stringify([pkg.dependencies, pkg.expo]);
  };

  if (git('status', '--porcelain')) fail('commit first: the tree has changes');
  const head = git('rev-parse', 'HEAD');
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const count = Number(pkg.updates?.builds ?? 2);
  const oldest = String(pkg.updates?.oldestBuild ?? '0.0.0');
  console.log(`Commit ${head.slice(0, 7)}, channel ${channel}, platforms ${platforms.join(', ')}; builds from ${oldest}`);

  if (!dryRun) {
    for (const check of ['typecheck', 'lint', 'test']) {
      const run = spawnSync('yarn', [check], { stdio: ['ignore', 'ignore', 'inherit'] });
      if (run.status !== 0) fail(`yarn ${check} failed`);
    }
  }

  /** @type {any} */
  let ledgerDoc = null;
  if (buildsFile) {
    ledgerDoc = JSON.parse(readFileSync(buildsFile, 'utf8'));
  } else if (source === 'github') {
    const url = process.env.NBT_STORE_BUILDS_URL || DEFAULT_BUILDS_URL;
    const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'nbtfoundry-mobile-app' } });
    if (response.status === 404) {
      console.warn(`publish-update: ${url} returned 404; falling back to eas build:list`);
    } else if (!response.ok) {
      fail(`failed to fetch ${url}: HTTP ${response.status}`);
    } else {
      ledgerDoc = await response.json();
    }
  }

  /** @type {any[]} */
  const updates = eas('update:list', '--branch', channel, '--limit', '50').currentPage ?? [];

  /** @param {'android' | 'ios'} platform */
  const publish = platform => {
    if (dryRun) return;
    const run = spawnSync('npx', ['eas-cli', 'update', '--channel', channel, '--environment', channel,
      '--platform', platform, '--message', message, '--upload-source-maps', '--non-interactive'], { stdio: 'inherit' });
    if (run.status !== 0) throw new Error('eas update failed');
  };

  /** @type {string[]} */
  const report = [];
  let totalTargets = 0;
  for (const platform of platforms) {
    const ours = runtimeHere(platform);
    const rawList = ledgerDoc
      ? ledgerBuilds(ledgerDoc, platform, channel)
      : eas('build:list', '--platform', platform, '--channel', channel, '--status', 'finished', '--limit', '30');
    const targets = newestBuilds(rawList, count);
    if (!targets.length) {
      console.log(`No finished ${channel} ${platform} build.`);
      continue;
    }
    totalTargets += targets.length;
    console.log(`${platform} runtime ${ours}`);
    if (!targets.some(b => b.runtime === ours)) {
      console.log(`No ${channel} ${platform} build on runtime ${ours} yet: its native side comes with the next store build.`);
    }
    for (const build of targets) {
      const name = `${platform} ${build.version} (${build.code}, ${build.runtime})`;
      const last = updates.find(u => u.runtimeVersion === build.runtime && !u.isRollBackToEmbedded && hasPlatform(u, platform));
      const lastCommit = last ? (eas('update:view', last.group)[0]?.gitCommitHash ?? '') : '';
      const base = known(lastCommit) ? lastCommit : known(build.commit) && !last ? build.commit : '';
      if (base && !bundled(git('diff', '--name-only', base, head).split('\n').filter(Boolean)).length) {
        report.push(`${name}: nothing new since ${last ? 'its last update' : 'the build'} (${base.slice(0, 7)})`);
        continue;
      }
      if (build.runtime === ours) {
        publish(platform);
        report.push(`${name}: ${dryRun ? 'would publish' : 'published'}`);
        continue;
      }
      if (versionBelow(build.version, oldest)) {
        report.push(`${name}: skipped, older than updates.oldestBuild ${oldest}`);
        continue;
      }
      if (!known(build.commit)) {
        report.push(`${name}: skipped, its commit ${build.commit.slice(0, 7)} is not here (git fetch)`);
        continue;
      }
      if (dependenciesAt(git('show', `${build.commit}:package.json`)) !== dependenciesAt(readFileSync('package.json', 'utf8'))) {
        report.push(`${name}: skipped, native libraries changed since: it needs the store build`);
        continue;
      }
      const theirs = nativeAt(build.commit);
      const mine = nativeAt('HEAD');
      const changed = git('diff', '--name-only', build.commit, head, '--', ...NATIVE).split('\n').filter(f => f && isNativeFor(f, platform));
      const stat = changed.length
        ? git('diff', '--stat', build.commit, head, '--', ...changed).split('\n').map(line => `  ${line.trim()}`).join('\n')
        : '  none';
      console.log(`\n${name}: native changes since its build (the JavaScript must not need them):\n${stat}`);
      try {
        for (const file of mine) if (!theirs.includes(file)) rmSync(file, { force: true });
        git('restore', `--source=${build.commit}`, '--worktree', '--', ...theirs);
        const got = runtimeHere(platform);
        if (got !== build.runtime) throw new Error(`its native side gives runtime ${got}, not ${build.runtime}`);
        publish(platform);
        report.push(`${name}: ${dryRun ? 'would publish' : 'published'}, with its own native side`);
      } catch (error) {
        report.push(`${name}: NOT published: ${error instanceof Error ? error.message : error}`);
      } finally {
        for (const file of theirs) if (!mine.includes(file)) rmSync(file, { force: true });
        git('restore', '--source=HEAD', '--worktree', '--', ...mine);
        if (git('status', '--porcelain')) {
          console.error('publish-update: the tree differs from HEAD: git restore --source=HEAD --worktree . ; git status');
        }
      }
    }
  }
  if (!totalTargets) fail(`no finished ${channel} build`);
  console.log(`\n${report.join('\n')}`);
  if (report.some(line => line.includes('NOT published'))) process.exit(1);
}
