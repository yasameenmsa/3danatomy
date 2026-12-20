import './style.css';
import { CATALOG, catalogByKey, type CatalogEntry } from './catalog';
import type { AnatomyViewer, ModelPart } from './viewer'; // type-only: zero runtime cost

/**
 * Lightest shell: paints immediately (inline SVG skeleton in index.html),
 * then lazy-loads the Three.js viewer chunk. The catalog and labels are
 * the original site's own (data/open3dModels.ts), models byte-identical.
 */
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const viewport = $('#viewport');
const select = $('#modelSelect') as HTMLSelectElement;
const descEl = $('#modelDesc');
const stateEl = $('#modelState');
const progressEl = $('#modelProgress') as HTMLProgressElement;
let viewer: AnatomyViewer | null = null;
let desired: CatalogEntry = catalogByKey('overview-skeleton'); // start: bones only

/** Parts for a catalog entry. Full-anatomy stacks like the original site.
 *  Every composite asset is the model's RIGHT side in one shared body
 *  frame (midline x=0; the skeleton file itself is right-side bones plus
 *  midline structures), so each part gets per-mesh mirroring and both
 *  sides render together — muscles on the skeleton, left and right. */
function partsFor(entry: CatalogEntry): ModelPart[] {
  if (entry.key === 'full-anatomy') {
    return [
      { url: 'models/open3d/overview-skeleton.glb', mirror: true },
      { url: 'models/open3d/muscles-thorax-abdomen.glb', mirror: true },
      { url: 'models/open3d/upper-limb.glb', mirror: true },
      { url: 'models/open3d/lower-limb.glb', mirror: true },
    ];
  }
  return entry.files.map((url) => ({ url, mirror: entry.mirror }));
}
let svgRemoved = false;

// Catalog picker, grouped by the original regions.
for (const region of [...new Set(CATALOG.map((e) => e.region))]) {
  const group = document.createElement('optgroup');
  group.label = region;
  for (const e of CATALOG.filter((x) => x.region === region)) {
    const opt = document.createElement('option');
    opt.value = e.key;
    opt.textContent = `${e.labelAr} — ${e.labelEn}`;
    group.appendChild(opt);
  }
  select.appendChild(group);
}
select.value = desired.key;

const moreBtn = $('#moreBtn') as HTMLButtonElement;
function loadEntry(entry: CatalogEntry): void {
  desired = entry;
  select.value = entry.key;
  moreBtn.textContent = entry.key === 'full-anatomy'
    ? 'إخفاء العضلات — العظام فقط'
    : 'عرض المزيد: التشريح الكامل بعضلاته وأوعيته';
  descEl.innerHTML = `<b>${entry.labelAr}</b> — ${entry.descriptionAr}<br><span dir="ltr">${entry.labelEn}. ${entry.descriptionEn}</span>`;
  if (viewer) void viewer.loadModel(partsFor(entry));
}
select.addEventListener('change', () => loadEntry(catalogByKey(select.value)));
moreBtn.addEventListener('click', () => {
  loadEntry(desired.key === 'full-anatomy' ? catalogByKey('overview-skeleton') : catalogByKey('full-anatomy'));
});
descEl.innerHTML = `<b>${desired.labelAr}</b> — ${desired.descriptionAr}`;

$('#file').addEventListener('change', (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f && viewer) {
    descEl.textContent = `نموذج مخصص: ${f.name}`;
    void viewer.loadModel([{ url: URL.createObjectURL(f) }]);
  }
});
$('#loadUrl').addEventListener('click', () => {
  const url = $('#url') as HTMLInputElement;
  if (url.value.trim() && viewer) {
    descEl.textContent = 'نموذج مخصص (رابط خارجي)';
    void viewer.loadModel([{ url: url.value.trim() }]);
  }
});

// Weak-device harness: cycle 5 heavy originals 5 times, heap must stay flat.
$('#stress').addEventListener('click', async (e) => {
  if (!viewer) return;
  const btn = e.currentTarget as HTMLButtonElement;
  btn.disabled = true;
  const out = $('#stressResult');
  out.textContent = 'جارٍ ٥ دورات × ٥ نماذج أصلية ثقيلة (فتح/إغلاق كامل)…';
  const sets: ModelPart[][] = [
    [{ url: 'models/open3d/upper-limb.glb' }],
    [{ url: 'models/open3d/lower-limb.glb' }],
    [{ url: 'models/open3d/overview-skeleton.glb' }],
    [{ url: 'models/open3d/hand.glb' }],
    [{ url: 'models/open3d/zone-shoulder.glb' }],
  ];
  const { heapBefore, heapAfter } = await viewer.stressTest(sets, 5);
  out.textContent =
    `اكتمل: JS heap قبل ${heapBefore ?? 'n/a'}MB ← بعد ${heapAfter ?? 'n/a'}MB. ` +
    'أي نموّ مستمر بين الدورات = تسرب يجب إصلاحه قبل النشر.';
  await viewer.loadModel(partsFor(desired));
  btn.disabled = false;
});

// Cache models after first load (HTTPS or localhost only — SW requirement).
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  void navigator.serviceWorker.register(new URL('sw.js', location.href));
}

// Lazy-load Three.js viewer chunk, then load the default catalog entry.
const { AnatomyViewer: Viewer } = await import('./viewer');
viewer = new Viewer(viewport, {
  onState(state, detail) {
    stateEl.className = `state ${state}`;
    stateEl.textContent =
      state === 'ready' ? 'جاهز' : state === 'loading' ? 'يُحمَّل…' : `خطأ: ${detail ?? ''}`;
    if (state === 'error') stateEl.title = detail ?? '';
    if (state !== 'loading') progressEl.style.display = 'none';
    if (state === 'ready' && !svgRemoved) {
      svgRemoved = true;
      viewport.querySelector('svg.ph-skeleton')?.remove();
    }
    viewer?.requestRender();
  },
  onProgress(fraction) {
    progressEl.style.display = 'block';
    progressEl.value = fraction;
  },
  onStats(s) {
    $('#tris').textContent = s.triangles.toLocaleString('en');
    $('#calls').textContent = String(s.drawCalls);
    $('#layersMem').textContent = String(s.modelsInMemory);
    $('#heap').textContent = s.jsHeapMB === null ? 'n/a' : `${s.jsHeapMB} MB`;
  },
});
$('#lod').textContent =
  `${viewer.lod.tier === 'mobile' ? 'هاتف (خفيف)' : 'سطح مكتب'} — النماذج أصلية كاملة التفاصيل (بلا تبسيط)`;
void viewer.loadModel(partsFor(desired));
