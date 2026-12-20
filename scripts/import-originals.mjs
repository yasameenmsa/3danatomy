#!/usr/bin/env node
/**
 * Import the ORIGINAL Open3DModel assets exactly as shipped by the previous
 * site (yasameenmsa/open3dmodel-app), byte-for-byte.
 *
 * Why not recompress? Those GLBs are Draco-compressed (Blender export).
 * Measured on overview-skeleton.glb (3.42 MB Draco):
 *   Meshopt (gltf-transform) ......... 5.38 MB  (larger)
 *   gltfpack -cc (quantized) ......... 4.6 MB   (larger)
 *   Draco re-encode .................. 3.63 MB  (larger)
 * Draco is already the smallest lossless form here, so we keep the original
 * bytes untouched (100% geometry/texture fidelity) and serve them with the
 * Draco decoder. The size win vs. the old site: only the 30 catalog files
 * actually displayed are shipped (duplicates between models/ and
 * models/open3d/ dropped), and only the selected model is fetched.
 *
 * Usage: node scripts/import-originals.mjs <open3dmodel-app checkout>
 *   e.g. npm run models -- ../open3dmodel-app
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcRepo = process.argv[2] ?? join(root, '..', 'open3dmodel-app');
const dataFile = join(srcRepo, 'data', 'open3dModels.ts');
if (!existsSync(dataFile)) {
  console.error(`Original catalog not found at ${dataFile}\nClone it first: git clone https://github.com/yasameenmsa/open3dmodel-app ../open3dmodel-app`);
  process.exit(1);
}

// Parse the original catalog (same entries/labels/files as displayed before).
const ts = readFileSync(dataFile, 'utf8');
const entryRe = /\{\s*key: '([^']+)',\s*region: '([^']+)',\s*labelEn: '([^']+)',\s*labelAr: '([^']+)',\s*descriptionEn: '([^']+)',\s*descriptionAr: '([^']+)',\s*file: '([^']+)'/gs;
const entries = [...ts.matchAll(entryRe)].map((m) => ({
  key: m[1], region: m[2], labelEn: m[3], labelAr: m[4], descriptionEn: m[5], descriptionAr: m[6], file: m[7].replace(/^\//, ''),
}));
if (!entries.length) { console.error('No catalog entries parsed'); process.exit(1); }

// Composite "full anatomy" stacking, exactly as CeoAnatomyModel.tsx did.
const COMPOSITE = ['models/open3d/overview-skeleton.glb', 'models/open3d/muscles-thorax-abdomen.glb', 'models/open3d/upper-limb.glb', 'models/open3d/lower-limb.glb'];

// Entries whose assets are the model's RIGHT side only (verified by a
// per-mesh geometry audit: right meshes at x<=0, midline meshes crossing
// x=0, zero left-only meshes). The viewer mirrors right-side meshes
// per-mesh about x=0 to reconstruct the left side, skipping midline
// meshes — so bilateral/merged meshes are never duplicated.
// Includes the original site's UNILATERAL_PREFIXES set, plus assets whose
// right-side meshes the original missed because they use a bare 'r'
// suffix (overview-skeleton, skull, colored-skull, muscle-attachments).
// Deliberately excluded (already complete, centered at x=0):
// exploded-skull, skull-base, vertebrae.
const MIRROR_KEYS = new Set([
  'overview-skeleton', 'skull', 'colored-skull', 'muscle-attachments-trunk',
  'upper-limb', 'lower-limb', 'hand', 'rotator-cuff', 'shoulder-complete', 'elbow-complete',
  'upper-limb-bones', 'shoulder-joints', 'axio-appendicular', 'arm-muscles', 'forearm-muscles',
  'brachial-plexus', 'radial-nerve', 'median-nerve', 'axillary-nerve', 'ulnar-nerve',
  'musculocutaneous-nerve', 'hip-complete', 'knee-complete', 'ankle-foot-complete',
  'lower-limb-attachments', 'trunk-muscles', 'inguinal-femoral', 'pelvis-perineum',
]);

const uniqueFiles = [...new Set(entries.map((e) => e.file))];
const manifest = {};
let totalBytes = 0;
for (const rel of uniqueFiles) {
  const src = join(srcRepo, 'public', rel);
  const dst = join(root, 'public', rel);
  if (!existsSync(src)) { console.error(`Missing original: ${src}`); process.exit(1); }
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
  if (sha(src) !== sha(dst)) { console.error(`Hash mismatch after copy: ${rel}`); process.exit(1); }
  const bytes = readFileSync(dst).length;
  totalBytes += bytes;
  manifest[basename(rel)] = { path: rel, bytes, sha256: sha(dst).slice(0, 16) };
  console.log(`${(bytes / 1048576).toFixed(2)} MB  ${rel}`);
}
mkdirSync(join(root, 'public', 'models'), { recursive: true });
writeFileSync(join(root, 'public', 'models', 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// Generate src/catalog.ts from the parsed original entries.
const q = (s) => JSON.stringify(s);
const lines = entries.map((e) => {
  const files = e.key === 'full-anatomy' ? COMPOSITE : [e.file];
  const mirror = e.key !== 'full-anatomy' && MIRROR_KEYS.has(e.key) ? ', mirror: true' : '';
  return `  { key: ${q(e.key)}, region: ${q(e.region)}, labelEn: ${q(e.labelEn)}, labelAr: ${q(e.labelAr)}, descriptionEn: ${q(e.descriptionEn)}, descriptionAr: ${q(e.descriptionAr)}, files: [${files.map(q).join(', ')}]${mirror} },`;
});
writeFileSync(join(root, 'src', 'catalog.ts'), `/**
 * Open3DModel catalog — entries ported verbatim (keys, regions, Ar/En labels
 * and descriptions) from the previous site's data/open3dModels.ts.
 * Generated by scripts/import-originals.mjs — do not edit by hand;
 * re-run that script after updating the source repo.
 * \`files\` holds 1 GLB per entry, except full-anatomy which stacks the same
 * 4 GLBs the previous CEO viewer stacked (skeleton, trunk muscles,
 * upper limb, lower limb).
 */
export interface CatalogEntry {
  key: string;
  region: string;
  labelEn: string;
  labelAr: string;
  descriptionEn: string;
  descriptionAr: string;
  files: string[];
  /** Right-side-only source asset: viewer mirrors its right-side meshes
   *  (per-mesh, about the anatomical midline x=0) to reconstruct the left. */
  mirror?: boolean;
}

export const CATALOG: CatalogEntry[] = [
${lines.join('\n')}
];

export const catalogByKey = (key: string): CatalogEntry => CATALOG.find((e) => e.key === key) ?? CATALOG[0];
`);
console.log(`\n${uniqueFiles.length} unique originals (${(totalBytes / 1048576).toFixed(1)} MB total, byte-identical) + src/catalog.ts regenerated.`);
