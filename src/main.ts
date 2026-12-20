import './style.css';
import { LAYERS, type LayerId } from './config';
import type { AnatomyViewer } from './viewer'; // type-only: zero runtime cost

/**
 * Lightest shell: this module is tiny and paints immediately (inline SVG
 * skeleton in index.html). Three.js + the viewer load lazily afterwards
 * as a separate chunk; layer toggles made before it lands are queued.
 */
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const viewport = $('#viewport');
const stateEls = new Map<LayerId, HTMLElement>();
const progressEls = new Map<LayerId, HTMLProgressElement>();
const checks = new Map<LayerId, HTMLInputElement>();
const desired = new Map<LayerId, boolean>(LAYERS.map((l) => [l.id, l.defaultOn]));
let viewer: AnatomyViewer | null = null;

// Layer toggles (built before the viewer chunk arrives).
const layersBox = $('#layers');
for (const def of LAYERS) {
  const row = document.createElement('label');
  row.className = 'layer';
  row.innerHTML = `
    <input type="checkbox" ${def.defaultOn ? 'checked' : ''} />
    <span class="names"><span class="ar">${def.labelAr}</span> · <span class="en">${def.labelEn}</span></span>
    <span class="state off">${def.defaultOn ? 'يُحمَّل…' : 'متوقف'}</span>`;
  const input = row.querySelector<HTMLInputElement>('input')!;
  checks.set(def.id, input);
  stateEls.set(def.id, row.querySelector<HTMLElement>('.state')!);
  input.addEventListener('change', () => {
    desired.set(def.id, input.checked);
    if (viewer) void viewer.setLayerVisible(def.id, input.checked);
  });
  layersBox.appendChild(row);
  const p = document.createElement('progress');
  p.max = 1; p.value = 0;
  progressEls.set(def.id, p);
  layersBox.appendChild(p);
}

$('#file').addEventListener('change', (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f && viewer) {
    checks.get('skeleton')!.checked = true;
    desired.set('skeleton', true);
    viewer.setLayerSource('skeleton', URL.createObjectURL(f));
  }
});
$('#loadUrl').addEventListener('click', () => {
  const url = $('#url') as HTMLInputElement;
  if (url.value.trim() && viewer) {
    checks.get('skeleton')!.checked = true;
    desired.set('skeleton', true);
    viewer.setLayerSource('skeleton', url.value.trim());
  }
});
$('#stress').addEventListener('click', async (e) => {
  if (!viewer) return;
  const btn = e.currentTarget as HTMLButtonElement;
  btn.disabled = true;
  const out = $('#stressResult');
  out.textContent = 'جارٍ ٥ دورات كاملة (فتح/إغلاق كل الطبقات)…';
  const { heapBefore, heapAfter } = await viewer.stressTest(5);
  for (const [id, input] of checks) input.checked = viewer.state(id) === 'ready';
  out.textContent =
    `اكتمل: JS heap قبل ${heapBefore ?? 'n/a'}MB ← بعد ${heapAfter ?? 'n/a'}MB. ` +
    'أي نموّ مستمر بين الدورات = تسرب يجب إصلاحه قبل النشر.';
  btn.disabled = false;
});

// Cache models after first load (HTTPS or localhost only — SW requirement).
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  void navigator.serviceWorker.register(new URL('sw.js', location.href));
}

// Lazy-load Three.js viewer chunk, then replay queued layer states.
const { AnatomyViewer: Viewer } = await import('./viewer');
viewer = new Viewer(viewport, {
  onLayerState(id, state, detail) {
    const el = stateEls.get(id);
    if (el) {
      el.className = `state ${state}`;
      el.textContent =
        state === 'ready' ? 'جاهز' : state === 'loading' ? 'يُحمَّل…' :
        state === 'error' ? `خطأ: ${detail ?? ''}` : 'متوقف';
      if (state === 'error') el.title = detail ?? '';
    }
    const p = progressEls.get(id);
    if (p && state !== 'loading') p.style.display = 'none';
    viewer?.requestRender();
  },
  onProgress(id, fraction) {
    const p = progressEls.get(id);
    if (p) { p.style.display = 'block'; p.value = fraction; }
  },
  onStats(s) {
    $('#tris').textContent = s.triangles.toLocaleString('en');
    $('#calls').textContent = String(s.drawCalls);
    $('#layersMem').textContent = String(s.layersInMemory);
    $('#heap').textContent = s.jsHeapMB === null ? 'n/a' : `${s.jsHeapMB} MB`;
  },
});
// Canvas replaces the instant SVG placeholder.
viewport.querySelector('svg.ph-skeleton')?.remove();
$('#lod').textContent = `${viewer.lod.tier === 'mobile' ? 'هاتف (خفيف)' : 'سطح مكتب'} — ${viewer.lod.reasons.join('، ')}`;
for (const def of LAYERS) if (desired.get(def.id)) void viewer.setLayerVisible(def.id, true);
