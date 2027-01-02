import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
export const output = join(root, 'exported');
const repo = 'master3243/poe2-guild-stash-tracker';
export const site = 'https://master3243.github.io/poe2-guild-stash-tracker/';
const tag = 'stash-data';
const asset = 'stash.csv.gz.enc';
const configPath = join(output, 'config.json');
const assetPath = join(output, asset);
const bundledGh = join(output, '.github-tools', 'gh.exe');
const gh = existsSync(bundledGh) ? bundledGh : 'gh';

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function packStash(csv, guildMotto = '') {
  if (typeof guildMotto !== 'string') throw new Error('guild_motto in exported/config.json must be a string.');
  return Buffer.from(JSON.stringify({ csv, guild_motto: guildMotto }));
}

export function encryptPayload(payload, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const compressed = gzipSync(payload);
  return Buffer.concat([nonce, cipher.update(compressed), cipher.final(), cipher.getAuthTag()]);
}

function save(path, data) {
  const temp = `${path}.tmp`;
  writeFileSync(temp, data, { mode: 0o600 });
  renameSync(temp, path);
}

export function loadConfig() {
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf-8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('Could not read exported/config.json.');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('Invalid exported/config.json.');
  }
  return config;
}

export function saveConfig(config) {
  save(configPath, JSON.stringify(config, null, 2) + '\n');
}

function loadKey(config) {
  if (config.dashboard_key === undefined) {
    if (config.publication || existsSync(join(output, 'share-link.txt'))) {
      throw new Error('Restore dashboard_key in exported/config.json to keep existing links working.');
    }
    config.dashboard_key = randomBytes(32).toString('base64url');
    saveConfig(config);
  }
  const encoded = config.dashboard_key;
  if (typeof encoded !== 'string') throw new Error('Invalid dashboard_key in exported/config.json.');
  const key = Buffer.from(encoded, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== encoded) {
    throw new Error('Invalid dashboard_key in exported/config.json. Restore your original key.');
  }
  save(join(output, 'share-link.txt'), `${site}#key=${encoded}\n`);
  return key;
}

function github(args, capture = false) {
  const result = spawnSync(gh, args, { encoding: 'utf-8', stdio: capture ? 'pipe' : 'inherit', windowsHide: true });
  if (result.error) throw new Error(`Could not run GitHub CLI: ${result.error.message}`);
  if (result.status !== 0) throw new Error(result.stderr?.trim() || `GitHub CLI failed: ${args.slice(0, 2).join(' ')}`);
  return result.stdout?.trim();
}

async function releaseAsset() {
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub Release lookup failed (HTTP ${response.status}).`);
  return (await response.json()).assets.find(item => item.name === asset) ?? {};
}

async function verifyPages(expected) {
  const published = new URL(asset, site);
  const deadline = Date.now() + 240_000;
  console.log('Waiting for GitHub Pages to serve the new file...');
  while (Date.now() < deadline) {
    published.searchParams.set('verify', `${expected.slice(0, 12)}-${Date.now()}`);
    try {
      const response = await fetch(published, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      if (response.ok && sha256(Buffer.from(await response.arrayBuffer())) === expected) return;
    } catch {
      // Pages may be unavailable during its deployment. Try again before the deadline.
    }
    await sleep(5000);
  }
  throw new Error(`Pages has not served the new asset yet. Check https://github.com/${repo}/actions and rerun to verify.`);
}

async function main() {
  const config = loadConfig();
  const key = loadKey(config);
  if (process.argv[2] === '--prepare-link') {
    console.log('Share link saved to exported/share-link.txt.');
    return;
  }
  const csv = readFileSync(join(output, 'stash.csv'), 'utf-8');
  const payload = packStash(csv, config.guild_motto);
  const sourceSha = sha256(payload);
  const keyId = sha256(key);
  const state = config.publication ?? {};
  if (typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('Invalid publication state in exported/config.json.');
  }
  config.publication = state;
  if (state.source_sha256 === sourceSha && state.key_id === keyId && state.published) {
    console.log('Stash data unchanged. Upload skipped.');
    return;
  }

  if (state.source_sha256 !== sourceSha || state.key_id !== keyId || !existsSync(assetPath) ||
      sha256(readFileSync(assetPath)) !== state.asset_sha256) {
    const encrypted = encryptPayload(payload, key);
    save(assetPath, encrypted);
    Object.assign(state, { source_sha256: sourceSha, key_id: keyId, asset_sha256: sha256(encrypted), published: false });
    saveConfig(config);
  }

  try {
    github(['auth', 'status', '--hostname', 'github.com'], true);
  } catch {
    throw new Error('Sign in once with src-exporter/sign-in.cmd, then rerun export_once.cmd.');
  }

  const remote = await releaseAsset();
  if (remote === null) {
    github(['release', 'create', tag, assetPath, '--repo', repo, '--title', 'Encrypted stash data',
      '--notes', 'Encrypted guild stash dashboard data.', '--latest=false']);
  } else if (remote.digest !== `sha256:${state.asset_sha256}`) {
    github(['release', 'upload', tag, assetPath, '--clobber', '--repo', repo]);
  }
  github(['workflow', 'run', 'deploy.yml', '--repo', repo, '--ref', 'main', '-f', `asset_sha256=${state.asset_sha256}`]);
  await verifyPages(state.asset_sha256);
  state.published = true;
  saveConfig(config);
  console.log(`Verified live upload ${state.asset_sha256.slice(0, 12)}. Share link: exported/share-link.txt`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    console.error(`Publish failed: ${error.message}`);
    process.exitCode = 1;
  });
}
