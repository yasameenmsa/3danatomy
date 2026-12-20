import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { pickLod, type LodDecision } from './lod';
import { disposeObject } from './dispose';

export type LoadState = 'loading' | 'ready' | 'error';

export interface ViewerEvents {
  onState?: (state: LoadState, detail?: string) => void;
  onProgress?: (fraction: number) => void;
  onStats?: (s: ViewerStats) => void;
}

export interface ViewerStats {
  drawCalls: number;
  triangles: number;
  jsHeapMB: number | null;
  modelsInMemory: number;
}

export interface ModelPart {
  url: string;
  /** Per-mesh bilateral completion: every mesh lying entirely on the
   *  model's right side (x ≤ 0 in the asset's own coordinates — all
   *  body-frame assets share the anatomical midline x=0, verified by
   *  geometry audit) gets a mirrored clone about x=0, reconstructing
   *  the left side. Meshes crossing the midline (vertebrae, sternum,
   *  merged bilateral bones) already span both sides and are skipped.
   *  This mirrors the original site's shouldMirrorMesh approach, but
   *  driven by geometry so midline structures are never duplicated. */
  mirror?: boolean;
}

const MIRROR_MAT = new THREE.Matrix4().makeScale(-1, 1, 1);

/** Add mirrored clones of all right-side (x ≤ 0) meshes under `root`. */
function mirrorRightMeshes(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
  const mirrorRoot = new THREE.Group();
  mirrorRoot.name = '__mirror';
  const box = new THREE.Box3();
  for (const mesh of meshes) {
    box.setFromObject(mesh);
    // Right-side mesh: entirely at x ≤ 0 (2mm tolerance), with real extent.
    if (box.max.x > 0.002 || box.min.x >= -0.004) continue;
    const clone = mesh.clone(true) as THREE.Mesh;
    clone.matrixAutoUpdate = false;
    clone.matrix.multiplyMatrices(MIRROR_MAT, mesh.matrixWorld);
    clone.matrixWorldNeedsUpdate = true;
    mirrorRoot.add(clone);
  }
  if (mirrorRoot.children.length) root.add(mirrorRoot);
}

/**
 * Lightest viewer for the original Open3DModel catalog.
 *
 * - Original GLBs are Draco-compressed and shipped byte-identical
 *   (re-encoding to Meshopt measured larger: 5.4 MB vs 3.4 MB), so the
 *   viewer carries a Draco decoder (fetched lazily from /draco/) plus the
 *   tiny Meshopt decoder for externally optimized custom models.
 * - Exactly one model (or the full-anatomy composite group) in memory:
 *   loading anything new disposes the previous subtree completely —
 *   geometries, materials, textures — then `renderLists.dispose()`.
 * - Render on demand: `renderer.render()` runs only on control `change`,
 *   resize, or load completion. No rAF loop, no damping, no shadows.
 * - Pixel ratio / antialias tier from `pickLod()` (device capability);
 *   model detail itself is never reduced.
 */
export class AnatomyViewer {
  readonly lod: LodDecision;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private loader = new GLTFLoader();
  private current: THREE.Group | null = null;
  private gen = 0;
  private raf = 0;
  private needsRender = false;
  private resizeObs: ResizeObserver;
  private events: ViewerEvents;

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
    this.renderer.shadowMap.enabled = false;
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

    const draco = new DRACOLoader().setDecoderPath(`${import.meta.env.BASE_URL}draco/`);
    this.loader.setDRACOLoader(draco);
    this.loader.setMeshoptDecoder(MeshoptDecoder);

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
    const radius = box.getSize(new THREE.Vector3()).length() / 2 || 1;
    // Fit the bounding sphere in both axes so tall models are never cropped.
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
    const dist = radius / Math.sin(Math.min(vFov, hFov) / 2) * 1.02;
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.controls.update();
  }

  private disposeCurrent(): void {
    if (!this.current) return;
    this.scene.remove(this.current);
    disposeObject(this.current);
    this.current = null;
    this.renderer.renderLists.dispose();
  }

  /**
   * Load one catalog model, or the full-anatomy composite (several parts
   * stacked in one group, as the previous site did). All composite assets
   * share one body coordinate frame (anatomical midline x=0), so parts are
   * stacked raw — no alignment offsets. The previous model is disposed
   * first — never two models in memory.
   */
  async loadModel(parts: ModelPart[], opts: { bustCache?: boolean } = {}): Promise<void> {
    const gen = ++this.gen;
    this.disposeCurrent();
    this.events.onState?.('loading');
    this.requestRender();
    const group = new THREE.Group();
    try {
      for (const part of parts) {
        const url = new URL(part.url, location.href).toString();
        const finalUrl = opts.bustCache ? `${url}${url.includes('?') ? '&' : '?'}stress=${Date.now()}` : url;
        const gltf = await this.loader.loadAsync(finalUrl, (e) => {
          if (e.total > 0) this.events.onProgress?.(e.loaded / e.total);
        });
        if (this.gen !== gen) { // superseded while loading: discard, keep one model
          disposeObject(gltf.scene);
          this.renderer.renderLists.dispose();
          return;
        }
        if (part.mirror) mirrorRightMeshes(gltf.scene);
        group.add(gltf.scene);
      }
      this.current = group;
      this.scene.add(group);
      this.frameObject(group);
      this.events.onState?.('ready');
      this.requestRender();
    } catch (err) {
      disposeObject(group);
      this.renderer.renderLists.dispose();
      if (this.gen === gen) {
        this.events.onState?.('error', err instanceof Error ? err.message : String(err));
        this.requestRender();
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
      modelsInMemory: this.current ? 1 : 0,
    };
  }

  /** Weak-device harness: open/close each model set `cycles` times, report heap drift. */
  async stressTest(modelSets: ModelPart[][], cycles = 5): Promise<{ heapBefore: number | null; heapAfter: number | null }> {
    const heap = () => this.stats().jsHeapMB;
    const before = heap();
    for (let i = 0; i < cycles; i++) {
      for (const urls of modelSets) {
        await this.loadModel(urls, { bustCache: true });
        this.disposeCurrent();
        this.requestRender();
      }
    }
    if (modelSets.length) await this.loadModel(modelSets[0]);
    return { heapBefore: before, heapAfter: heap() };
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.controls.dispose();
    this.disposeCurrent();
    this.renderer.renderLists.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
