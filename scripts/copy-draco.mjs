#!/usr/bin/env node
/** Copy the Draco decoder (from the three package, version-matched to
 *  DRACOLoader) into public/draco/ so the WASM decoder resolves at runtime.
 *  The original Open3DModel GLBs are Draco-compressed; re-encoding them to
 *  Meshopt measured LARGER (5.4 MB vs 3.4 MB), so we keep Draco. */
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'three', 'examples', 'jsm', 'libs', 'draco', 'gltf');
const dst = join(root, 'public', 'draco');
if (!existsSync(src)) { console.error('three not installed — run `npm i` first.'); process.exit(1); }
mkdirSync(dst, { recursive: true });
for (const f of ['draco_wasm_wrapper.js', 'draco_decoder.wasm', 'draco_decoder.js']) cpSync(join(src, f), join(dst, f));
console.log('draco decoder → public/draco/');
