import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'exported');
const repo = 'master3243/poe2-guild-stash-tracker';
const site = 'https://master3243.github.io/poe2-guild-stash-tracker/';
const tag = 'stash-data';
const asset = 'stash.csv.gz.enc';
const statePath = join(output, 'publication.json');
const assetPath = join(output, asset);
const bundledGh = join(output, '.github-tools', 'gh.exe');
const gh = existsSync(bundledGh) ? bundledGh : 'gh';

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function encryptCsv(csv, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const compressed = gzipSync(csv);
  return Buffer.concat([nonce, cipher.update(compressed), cipher.final(), cipher.getAuthTag()]);
}

function save(path, data) {
  const temp = `${path}.tmp`;
  writeFileSync(temp, data, { mode: 0o600 });
  renameSync(temp, path);
}

function loadKey() {
  mkdirSync(output, { recursive: true });
  const path = join(output, 'dashboard-key.txt');
  if (!existsSync(path)) {
    if (existsSync(statePath)) throw new Error('Restore exported/dashboard-key.txt to keep existing links working.');
    writeFileSync(path, `${randomBytes(32).toString('base64url')}\n`, { flag: 'wx', mode: 0o600 });
  }
  const encoded = readFileSync(path, 'utf-8').trim();
  const key = Buffer.from(encoded, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== encoded) {
    throw new Error('Invalid dashboard-key.txt. Restore your original key to keep existing links working.');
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
  const key = loadKey();
  if (process.argv[2] === '--prepare-link') {
    console.log('Share link saved to exported/share-link.txt.');
    return;
  }
  const csv = readFileSync(join(output, 'guild_stash_history.csv'));
  const sourceSha = sha256(csv);
  const keyId = sha256(key);
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf-8')) : {};
  if (state.source_sha256 === sourceSha && state.key_id === keyId && state.published) {
    console.log('CSV unchanged. Upload skipped.');
    return;
  }

  if (state.source_sha256 !== sourceSha || state.key_id !== keyId || !existsSync(assetPath) ||
      sha256(readFileSync(assetPath)) !== state.asset_sha256) {
    const encrypted = encryptCsv(csv, key);
    save(assetPath, encrypted);
    Object.assign(state, { source_sha256: sourceSha, key_id: keyId, asset_sha256: sha256(encrypted), published: false });
    save(statePath, JSON.stringify(state) + '\n');
  }

  try {
    github(['auth', 'status', '--hostname', 'github.com'], true);
  } catch {
    throw new Error('Sign in once with src-exporter/sign-in.cmd, then rerun export.cmd.');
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
  save(statePath, JSON.stringify(state) + '\n');
  console.log(`Verified live upload ${state.asset_sha256.slice(0, 12)}. Share link: exported/share-link.txt`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    console.error(`Publish failed: ${error.message}`);
    process.exitCode = 1;
  });
}
