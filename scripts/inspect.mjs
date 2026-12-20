#!/usr/bin/env node
/**
 * Step 1 — Measure first.
 *
 * Parses each .glb (JSON chunk + image headers) and reports against budget:
 *   file < 10 MB (warn >5) · triangles < 300k · draw calls (primitives) < 100
 *   · textures ≤ 1024px
 *
 * Usage: node scripts/inspect.mjs [--strict] <file-or-dir...> [...]
 * --strict exits 1 when any file breaks budget (use in CI / before deploy).
 * For the full upstream report also run:
 *   npx gltf-transform inspect model.glb
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

export const BUDGET = { fileMB: 10, fileWarnMB: 5, triangles: 300_000, drawCalls: 100, texturePx: 1024 };

function imageSize(buf) {
  try {
    if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG') {
      return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xcc) {
          return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
        }
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
    if (buf.length > 20 && buf.toString('ascii', 12, 16) === 'WEBP') {
      const kind = buf.toString('ascii', 16, 20);
      if (kind === 'VP8X') return [1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3)];
      if (kind === 'VP8 ') return [buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff];
      if (kind === 'VP8L' && buf.length > 25) {
        const b = buf.readUInt32LE(21);
        return [(b & 0x3fff) + 1, ((b >> 14) & 0x3fff) + 1];
      }
    }
  } catch { /* unknown format → reported as ? */ }
  return [null, null];
}

export function inspectGlb(path) {
  const buf = readFileSync(path);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  const binStart = 20 + jsonLen + 8;

  let triangles = 0, vertices = 0, primitives = 0;
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      primitives++;
      const pos = json.accessors?.[prim.attributes?.POSITION];
      const idx = prim.indices !== undefined ? json.accessors?.[prim.indices] : null;
      const verts = idx ? idx.count : (pos?.count ?? 0);
      vertices += pos?.count ?? 0;
      if ((prim.mode ?? 4) === 4) triangles += Math.floor(verts / 3);
    }
  }

  const textures = (json.images ?? []).map((img) => {
    let size = 0, w = null, h = null;
    if (img.bufferView !== undefined) {
      const bv = json.bufferViews[img.bufferView];
      size = bv.byteLength;
      [w, h] = imageSize(buf.subarray(binStart + (bv.byteOffset ?? 0), binStart + (bv.byteOffset ?? 0) + bv.byteLength));
    }
    return { mimeType: img.mimeType ?? 'external', bytes: size, width: w, height: h };
  });

  const fileMB = buf.length / 1048576;
  // problems: {msg, fail}. Triangles/draw calls are WARN-only: shipped
  // originals deliberately keep full detail (e.g. overview-skeleton:
  // 508k tris / 144 calls) — still reported so nobody is surprised.
  const problems = [];
  if (fileMB > BUDGET.fileMB) problems.push({ msg: `file ${fileMB.toFixed(2)}MB > ${BUDGET.fileMB}MB`, fail: true });
  else if (fileMB > BUDGET.fileWarnMB) problems.push({ msg: `file ${fileMB.toFixed(2)}MB > warn ${BUDGET.fileWarnMB}MB`, fail: false });
  if (triangles > BUDGET.triangles) problems.push({ msg: `${triangles} triangles > ${BUDGET.triangles} (original detail kept)`, fail: false });
  if (primitives > BUDGET.drawCalls) problems.push({ msg: `${primitives} primitives/draw calls > ${BUDGET.drawCalls} (original detail kept)`, fail: false });
  for (const t of textures) {
    if (t.width && (t.width > BUDGET.texturePx || t.height > BUDGET.texturePx)) {
      problems.push({ msg: `texture ${t.width}x${t.height} > ${BUDGET.texturePx}px`, fail: true });
    }
  }
  return {
    path, fileMB, triangles, vertices,
    meshes: (json.meshes ?? []).length, primitives,
    nodes: (json.nodes ?? []).length, textures, problems,
    failed: problems.some((p) => p.fail),
  };
}

function collect(targets) {
  const files = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (extname(e.name) === '.glb') files.push(p);
    }
  };
  for (const t of targets) {
    if (statSync(t).isDirectory()) walk(t);
    else files.push(t);
  }
  return files;
}

const strict = process.argv.includes('--strict');
const targets = process.argv.slice(2).filter((a) => a !== '--strict');
if (!targets.length) { console.error('usage: inspect.mjs [--strict] <file-or-dir>...'); process.exit(2); }

let anyFail = false;
for (const f of collect(targets)) {
  const r = inspectGlb(f);
  anyFail ||= r.failed;
  const texKB = Math.round(r.textures.reduce((s, t) => s + t.bytes, 0) / 1024);
  const texMax = r.textures.reduce((m, t) => Math.max(m, t.width ?? 0), 0);
  const tex = r.textures.length ? `${r.textures.length} images, ${texKB}KB total, max ${texMax}px` : 'none';
  console.log(`\n${f}`);
  console.log(`  size ${r.fileMB.toFixed(3)} MB · triangles ${r.triangles.toLocaleString()} · vertices ${r.vertices.toLocaleString()}`);
  console.log(`  meshes ${r.meshes} · primitives(draw calls) ${r.primitives} · nodes ${r.nodes} · textures: ${tex}`);
  for (const p of r.problems) console.log(`  ${p.fail ? 'FAIL' : 'WARN'}  ${p.msg}`);
  if (!r.problems.length) console.log('  OK — within budget');
}
if (strict && anyFail) { console.error('\nBudget exceeded (--strict).'); process.exit(1); }
