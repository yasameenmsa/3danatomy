#!/usr/bin/env node
/**
 * OPTIONAL transcode for custom, uncompressed GLBs only.
 *
 * WARNING: do NOT run this on the catalog originals in public/models/open3d/.
 * They are Draco-compressed; measured re-encodes were all LARGER
 * (Draco 3.42 MB → Meshopt 5.38 MB → gltfpack 4.6 MB) and simplify would
 * destroy the detail the catalog deliberately keeps. Use
 * scripts/import-originals.mjs for those (byte-identical copies).
 *
 * This script exists for your own heavy/uncompressed models dropped into a
 * scratch directory: Meshopt + WebP≤1024 desktop + simplified `-lite` LOD.
 * It requires an explicit directory so it can never touch the originals
 * by accident. Usage:
 *   node scripts/optimize.mjs <scratchDir> [--ratio 0.3] [--keep-source]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'node_modules', '.bin', 'gltf-transform');
const args = process.argv.slice(2);
const ratio = args.includes('--ratio') ? args[args.indexOf('--ratio') + 1] : '0.3';
const writeDesktop = !args.includes('--keep-source');
const dir = args.find((a) => !a.startsWith('--') && a !== ratio);
if (!dir) { console.error('usage: optimize.mjs <scratchDir> [--ratio 0.3] [--keep-source]\n(Refusing to default: catalog originals in public/models/open3d must stay untouched.)'); process.exit(2); }
if (!existsSync(cli)) { console.error('Run `npm i` first (needs @gltf-transform/cli).'); process.exit(1); }
const run = (cmdArgs) => execFileSync(cli, cmdArgs, { stdio: 'inherit' });

const inputs = [];
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.glb') && !e.name.endsWith('-lite.glb')) inputs.push(p);
  }
};
walk(dir);
if (!inputs.length) { console.error(`No .glb sources under ${dir}.`); process.exit(1); }

const tmp = mkdtempSync(join(tmpdir(), 'gltf-'));
try {
  inputs.forEach((src, idx) => {
    const name = basename(src, '.glb');
    const stage = join(tmp, `${idx}.glb`);
    const lite = join(dir, relative(dir, src)).replace(/\.glb$/, '-lite.glb');
    console.log(`\n== ${src} → ${lite} (Meshopt + WebP≤1024, simplify ratio ${ratio})`);
    run(['optimize', src, stage, '--compress', 'meshopt', '--texture-compress', 'webp', '--texture-size', '1024']);
    if (writeDesktop) run(['copy', stage, src]);
    const liteRaw = join(tmp, `${idx}-lite-raw.glb`);
    run(['simplify', stage, liteRaw, '--ratio', ratio, '--error', '0.001']);
    run(['optimize', liteRaw, lite, '--compress', 'meshopt', '--texture-compress', 'webp', '--texture-size', '1024']);
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log('\nDone.');
