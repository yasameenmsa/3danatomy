import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { layerById, type LayerId } from './config';
import { pickLod, type LodDecision } from './lod';
import { disposeObject } from './dispose';
import { buildPlaceholderSkeleton } from './placeholder';

export type LayerState = 'off' | 'loading' | 'ready' | 'error';

export interface ViewerEvents {
  onLayerState?: (id: LayerId, state: LayerState, detail?: string) => void;
  onProgress?: (id: LayerId, fraction: number) => void;
  onStats?: (s: ViewerStats) => void;
}

export interface ViewerStats {
  drawCalls: number;
  triangles: number;
  jsHeapMB: number | null;
  layersInMemory: number;
}

/**
 * Optimized anatomy viewer.
 *
 * - Render on demand: `renderer.render()` runs only when the controls fire
 *   `change`, the scene resizes, or a layer loads — never a rAF loop.
 *   (OrbitControls damping is OFF on purpose: damping needs per-frame updates.)
 * - Meshopt decoder only (13 KB module). No KTX2/Basis: shipped models are
 *   texture-free by construction, so a GPU transcoder would be dead weight.
 * - One model per layer in memory; switching/toggling disposes geometries,
 *   materials and textures, then `renderer.renderLists.dispose()`.
 * - A procedural placeholder is on screen instantly, replaced by the real
 *   skeleton the moment its GLB arrives.
 */
export class AnatomyViewer {
  readonly lod: LodDecision;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private loader = new GLTFLoader();
  private layers = new Map<LayerId, { group: THREE.Group | null; state: LayerState; gen: number }>();
  private placeholder: THREE.Group;
  private raf = 0;
  private needsRender = false;
  private resizeObs: ResizeObserver;
  private events: ViewerEvents;
  /** Per-layer URL overrides (user-supplied file/URL), keyed by layer id. */
  private overrides = new Map<LayerId, string>();

  constructor(private container: HTMLElement, events: ViewerEvents = {}) {
    this.events = events;
    this.lod = pickLod();

    this.renderer = new THREE.WebGLRenderer({
      antialias: this.lod.antialias,
      powerPreference: 'high-performance',
      alpha: true,
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, this.lod.pixelRatioCap));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = false; // shadows are a mobile GPU killer
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    this.camera.position.set(3.2, 2.4, 4.6);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 1.15));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(3, 5, 4);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xbfd4ff, 0.5);
    fill.position.set(-4, 1, -3);
    this.scene.add(fill);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = false; // render-on-demand (see class doc)
    this.controls.addEventListener('change', () => this.requestRender());

    // Meshopt only (fast phone decode for externally optimized GLBs;
    // Rust-generated models are plain and skip the decoder entirely).
    this.loader.setMeshoptDecoder(MeshoptDecoder);

    this.placeholder = buildPlaceholderSkeleton();
    this.scene.add(this.placeholder);
    this.frameObject(this.placeholder);

    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();
    this.requestRender();
  }

  /** Schedule exactly one render (coalesced) — the only path that draws. */
  requestRender(): void {
    this.needsRender = true;
    if (!this.raf) {
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        if (this.needsRender) {
          this.needsRender = false;
          this.renderer.render(this.scene, this.camera);
          this.events.onStats?.(this.stats());
        }
      });
    }
  }

  private resize(): void {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.requestRender();
  }

  private frameObject(obj: THREE.Object3D): void {
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    const dist = size * 1.15;
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, dist || 5);
    this.controls.update();
  }

  /** Content URL for a layer: user override > tier LOD > default. */
  private urlFor(id: LayerId, bustCache = false): string {
    const base = this.overrides.get(id) ?? layerById(id)[this.lod.tier];
    const url = new URL(base, location.href).toString();
    return bustCache ? `${url}${url.includes('?') ? '&' : '?'}stress=${Date.now()}` : url;
  }

  /** Point a layer at a user-supplied file URL or remote GLB. */
  setLayerSource(id: LayerId, url: string): void {
    this.overrides.set(id, url);
    if (this.state(id) !== 'off') void this.setLayerVisible(id, true);
  }

  state(id: LayerId): LayerState {
    return this.layers.get(id)?.state ?? 'off';
  }

  /**
   * Toggle a layer. ON: stream its GLB (progress reported), keep the
   * placeholder until the skeleton is ready. OFF: remove + dispose now —
   * memory is actually freed, not just hidden.
   */
  async setLayerVisible(id: LayerId, visible: boolean, opts: { bustCache?: boolean } = {}): Promise<void> {
    const prev = this.layers.get(id);
    const gen = (prev?.gen ?? 0) + 1;

    if (!visible) {
      if (prev?.group) {
        this.scene.remove(prev.group);
        disposeObject(prev.group);
        this.renderer.renderLists.dispose();
      }
      this.layers.set(id, { group: null, state: 'off', gen });
      this.events.onLayerState?.(id, 'off');
      this.requestRender();
      return;
    }

    this.layers.set(id, { group: prev?.group ?? null, state: 'loading', gen });
    this.events.onLayerState?.(id, 'loading');
    try {
      const gltf = await this.loader.loadAsync(this.urlFor(id, opts.bustCache), (e) => {
        if (e.total > 0) this.events.onProgress?.(id, e.loaded / e.total);
      });
      // Stale result (user toggled again meanwhile): dispose, don't keep two models.
      if (this.layers.get(id)?.gen !== gen) {
        disposeObject(gltf.scene);
        this.renderer.renderLists.dispose();
        return;
      }
      gltf.scene.name = `layer:${id}`;
      if (prev?.group) { this.scene.remove(prev.group); disposeObject(prev.group); }

      this.scene.add(gltf.scene);
      this.layers.set(id, { group: gltf.scene, state: 'ready', gen });

      if (id === 'skeleton') {
        // Real skeleton replaces the procedural placeholder.
        this.scene.remove(this.placeholder);
        disposeObject(this.placeholder);
        this.frameObject(gltf.scene);
      }
      this.events.onLayerState?.(id, 'ready');
      this.requestRender();
    } catch (err) {
      if (this.layers.get(id)?.gen === gen) {
        this.layers.set(id, { group: null, state: 'error', gen });
        this.events.onLayerState?.(id, 'error', err instanceof Error ? err.message : String(err));
      }
    }
  }

  stats(): ViewerStats {
    const info = this.renderer.info.render;
    const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    return {
      drawCalls: info.calls,
      triangles: info.triangles,
      jsHeapMB: mem ? Math.round((mem.usedJSHeapSize / 1048576) * 10) / 10 : null,
      layersInMemory: [...this.layers.values()].filter((l) => l.group).length,
    };
  }

  /** Weak-device harness: open/close every layer `cycles` times, report heap drift. */
  async stressTest(cycles = 5): Promise<{ heapBefore: number | null; heapAfter: number | null }> {
    const heap = () => this.stats().jsHeapMB;
    const before = heap();
    const ids: LayerId[] = ['skeleton', 'muscles', 'nerves', 'vessels'];
    for (let i = 0; i < cycles; i++) {
      for (const id of ids) await this.setLayerVisible(id, true, { bustCache: true });
      for (const id of ids) await this.setLayerVisible(id, false);
    }
    await this.setLayerVisible('skeleton', true);
    return { heapBefore: before, heapAfter: heap() };
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.controls.dispose();
    for (const l of this.layers.values()) if (l.group) disposeObject(l.group);
    disposeObject(this.placeholder);
    this.scene.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry?.dispose(); });
    this.renderer.renderLists.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
