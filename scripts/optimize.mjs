#!/usr/bin/env node
/**
 * Step 2 — Compress the models (biggest win).
 *
 * For every `public/models/<layer>.glb` produces `<layer>-lite.glb` (mobile LOD):
 *   1. gltf-transform optimize — Meshopt (NOT Draco: decodes faster on phones),
 *      WebP textures capped at 1024px, weld/prune/join to cut draw calls.
 *      Its output becomes the shipped DESKTOP model (source file replaced —
 *      keep your untouched master outside public/models/, pass --keep-source
 *      to skip this).
 *   2. gltf-transform simplify (ratio 0.3, error 0.001), then optimize again
 *      so the lite file is Meshopt-compressed too (simplify alone emits raw
 *      geometry and can end up larger than the desktop build).
 *
 * Usage: node scripts/optimize.mjs [modelsDir] [--ratio 0.3] [--keep-source]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'node_modules', '.bin', 'gltf-transform');
const args = process.argv.slice(2);
const ratio = args.includes('--ratio') ? args[args.indexOf('--ratio') + 1] : '0.3';
const writeDesktop = !args.includes('--keep-source');
const dir = args.find((a) => !a.startsWith('--') && a !== ratio) ?? join(root, 'public', 'models');

if (!existsSync(cli)) { console.error('Run `npm i` first (needs @gltf-transform/cli).'); process.exit(1); }
const run = (cmdArgs) => execFileSync(cli, cmdArgs, { stdio: 'inherit' });

const inputs = readdirSync(dir).filter((f) => f.endsWith('.glb') && !f.endsWith('-lite.glb')).sort();
if (!inputs.length) { console.error(`No .glb sources in ${dir} — run \`npm run samples\` first.`); process.exit(1); }

const tmp = mkdtempSync(join(tmpdir(), 'gltf-'));
try {
  for (const file of inputs) {
    const name = basename(file, '.glb');
    const src = join(dir, file);
    const stage = join(tmp, `${name}.glb`);
    const lite = join(dir, `${name}-lite.glb`);
    console.log(`\n== ${file} → ${name}-lite.glb (Meshopt + WebP≤1024, simplify ratio ${ratio})`);
    // Meshopt, not Draco. WebP (not KTX2 here: transmission size; KTX2 stays an option in the viewer).
    run(['optimize', src, stage, '--compress', 'meshopt', '--texture-compress', 'webp', '--texture-size', '1024']);
    if (writeDesktop) run(['copy', stage, src]);
    const liteRaw = join(tmp, `${name}-lite-raw.glb`);
    run(['simplify', stage, liteRaw, '--ratio', ratio, '--error', '0.001']);
    run(['optimize', liteRaw, lite, '--compress', 'meshopt', '--texture-compress', 'webp', '--texture-size', '1024']);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log('\nDone. Verify with: npm run inspect:strict');
