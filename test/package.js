import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Install the packed artifact outside the repository. Missing runtime files or
// dependencies can't accidentally resolve via the checkout's node_modules.
export async function installPackage(root) {
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--silent', '--json', '--pack-destination', root], { encoding: 'utf8' }));
  assert.deepEqual(pack.files.map(f => f.path).sort(), [
    'LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'package.json',
    'browser/index.js', 'browser/style.css', 'browser/worker.js', 'build/extension.js', 'server.js',
  ].sort());
  await writeFile(join(root, 'package.json'), '{"private":true}');
  // The temporary consumer must not inherit the caller project's npm settings
  // (notably npm 11's project-specific allow-scripts policy).
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  execFileSync('npm', ['install', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund',
    '--prefer-offline', '--no-save', join(root, pack.filename)], { cwd: root, env });
  const pkg = join(root, 'node_modules/pi-web-push');
  const manifest = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8'));
  const [plugin] = manifest.piWeb.plugins;
  assert.equal(plugin.id, 'pi-web-push');
  assert.equal(plugin.browserRoot, 'browser');
  assert.ok(manifest.keywords.includes('pi-web.dev-plugin'));
  const load = async file => (await import(pathToFileURL(join(pkg, file)))).default;
  assert.equal(typeof await load(manifest.pi.extensions[0]), 'function');
  assert.equal((await load(plugin.serverModule)).apiVersion, 5);
  assert.equal((await load(plugin.module)).apiVersion, 5);
  console.log('Verified package contents and script-free install:', pack.id, pack.integrity);
  // Pass the exact tested archive to the isolated release job. Never repack there.
  if (process.argv.includes('--keep-archive')) await copyFile(join(root, pack.filename), pack.filename);
  return pkg;
}

if (import.meta.main) {
  const root = await mkdtemp(join(tmpdir(), 'push-package-'));
  try {
    await installPackage(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
