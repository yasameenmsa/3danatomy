<img src="public/assets/icon.svg" width="64" height="64" alt="">

# 3dAnatomy — Open3DModel Anatomy Suite

Lightweight Three.js viewer for the **original Open3DModel catalog** — the
same elements, labels and descriptions as the previous site
(`yasameenmsa/open3dmodel-app`, `data/open3dModels.ts`), with the assets
shipped **byte-identical, full detail, nothing simplified away**.

## The models: originals, measured honestly

The catalog GLBs are Draco-compressed Blender exports. We measured every
re-encode route on `overview-skeleton.glb` (original: **3.42 MB**):

| route | result |
|---|---|
| Meshopt (gltf-transform optimize) | 5.38 MB — larger |
| gltfpack `-cc` (quantized) | 4.6 MB — larger |
| Draco re-encode | 3.63 MB — larger |

Draco is already the smallest lossless form for these dense meshes, so the
originals ship untouched (30 unique files, 67.7 MB total; duplicates between
`models/` and `models/open3d/` in the source repo are shipped once).
The size wins instead come from loading discipline: **only the selected
model is fetched**, one model lives in memory at a time, and the service
worker caches it after first load. Per-model triangle counts stay exactly
as authored (e.g. overview-skeleton: 508,782 tris / 144 draw calls —
`npm run inspect` reports these as warnings, by design).

Re-import/regenerate the catalog from a checkout of the original repo:

```bash
npm run models -- ../open3dmodel-app   # copies GLBs byte-identical, regenerates src/catalog.ts + manifest.json
```

## Viewer

- **Start: bones only.** The default view is `overview-skeleton`. The
  **«عرض المزيد»** button loads the composite stack as the previous CEO
  viewer built it (overview-skeleton + muscles-thorax-abdomen + upper-limb +
  lower-limb in one group); the button toggles back to bones-only.
- **Both sides shown**: every body asset — including the skeleton itself —
  is the model's RIGHT side only, authored in one shared body frame whose
  anatomical midline is x=0 (right-side meshes end at x≤0; midline
  structures like vertebrae/sternum sit at x=0; verified by a per-mesh
  geometry audit of all 30 files: zero left-only meshes anywhere). The
  viewer therefore completes each asset **per mesh**: meshes lying
  entirely on the right side get a mirrored clone about x=0 (shared
  geometry, negative-determinant matrix — GPU cost only), while meshes
  crossing the midline are left alone, so nothing is duplicated or
  offset. Composite parts stack raw in their shared frame and appear
  together exactly as authored. 28 of 32 catalog entries are completed
  this way; the exceptions (exploded skull, skull base, vertebrae) are
  already complete centered structures.
- **Decoders**: Draco (wasm from `public/draco/`, copied from the three
  package by `scripts/copy-draco.mjs`) for the originals; Meshopt for
  externally optimized custom models loaded via file/URL.
- **Render on demand**: draws only on control `change`, resize, or load —
  no rAF loop, no damping, no shadows. Pixel ratio/antialias adapt to the
  device (`src/lod.ts`); model detail is never reduced.
- **One model in memory**: switching disposes geometries/materials/textures
  completely, then `renderLists.dispose()`.
- **Weak-device harness**: «فتح/إغلاق كل الطبقات ×5» cycles five heavy
  originals five times (cache-busted) and reports JS heap drift.

## Legacy procedural generator (not shipped)

`tools/modelgen/` (zero-dependency Rust) generated fully parametric demo
models used in early iterations. They are no longer the shipped assets —
the originals above replaced them. Kept for reference/regeneration:
`npm run models:rust` writes them to `public/models-rust/` (gitignored).
`scripts/optimize.mjs` likewise remains only as an optional transcode tool
for your own uncompressed GLBs in a scratch directory; it refuses to run
without an explicit directory so it can never touch the originals.

## Hosting — GitHub Pages (current)

Live at https://yasameenmsa.github.io/3danatomy/ (`demo.mp4` included).
Deploy flow used:

1. `npm run build` → `dist/` (+ copy `demo.mp4` in).
2. Commit `dist/` orphan-style to branch `gh-pages`, force-push.
3. Pages source = `gh-pages` branch, path `/`.

For Cloudflare later: same `dist/` output works; `public/_headers` already
ships immutable caching for `/models/*` (use hashed filenames in
production), `sw.js` is `no-cache`, HTML revalidates.

## Layout

| Path | What |
|---|---|
| `public/models/open3d/*.glb` | Original catalog GLBs (Draco, byte-identical) |
| `src/catalog.ts` | Catalog entries (generated from the original site's data) |
| `src/viewer.ts` | Viewer: Draco+Meshopt loaders, one-model lifecycle, render-on-demand |
| `src/main.ts` | Light shell: catalog UI, SVG placeholder, lazy viewer chunk |
| `scripts/import-originals.mjs` | Copy originals + regenerate catalog/manifest |
| `scripts/inspect.mjs` | Per-model size/triangles/draw-calls/texture report |
| `scripts/copy-draco.mjs` | Copy Draco decoder into `public/draco/` (predev/prebuild) |
| `tools/modelgen/` | Legacy Rust procedural model generator (fallback/demos) |

Secrets: the GitHub token for `origin` pushes lives in `.env`
(`GH_PUSH_TOKEN`, gitignored — never commit it).
