import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

type L = 'ar' | 'en';
type T = Record<L, string>;
interface Muscle { match: string; ar: string; en: string; origin: string; insertion: string; nerve: string; action: T; test: string }
interface Scene { model: string; title: T; explain: T; muscles: Muscle[]; exercises: T[]; redFlags: T }

const UI = {
  ar: { ex: 'تمارين البيت', dose: 'الجرعة (يحددها المعالج)', share: 'شارك صورة للمريض', load: 'يُحمَّل…', fail: 'تعذّر تحميل المشهد. حدّث الصفحة.', origin: 'المنشأ', ins: 'المغرز', nerve: 'العصب', act: 'الوظيفة', test: 'الاختبار' },
  en: { ex: 'Home exercises', dose: 'Dosage (set by therapist)', share: 'Share image with patient', load: 'Loading…', fail: 'Could not load the scene. Reload the page.', origin: 'Origin', ins: 'Insertion', nerve: 'Nerve', act: 'Action', test: 'Test' },
};
const $ = (id: string) => document.getElementById(id)!;
const view = $('view');
const status = $('status');
let lang: L = 'ar';
let picked: Muscle | null = null;
let data: Scene;

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
camera.position.set(-0.4, 0.2, -1);
scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
camera.add(sun);
scene.add(camera);
const controls = new OrbitControls(camera, renderer.domElement);
const draw = () => renderer.render(scene, camera);
controls.addEventListener('change', draw);
new ResizeObserver(() => {
  const w = view.clientWidth, h = view.clientHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  draw();
}).observe(view);

const meshes: { mesh: THREE.Mesh; muscle?: Muscle }[] = [];
const bone = new THREE.MeshStandardMaterial({ color: 0xe8dcc4, roughness: 0.8 });
const idle = new THREE.MeshStandardMaterial({ color: 0xa85d5d, roughness: 0.7 });
const active = new THREE.MeshStandardMaterial({ color: 0xffb000, roughness: 0.5 });

/** Original glTF name of the mesh or its nearest named ancestor. */
function nameOf(o: THREE.Object3D): string {
  for (let n: THREE.Object3D | null = o; n; n = n.parent) if (n.userData.name) return n.userData.name;
  return '';
}

function select(m: Muscle) {
  picked = m;
  for (const x of meshes) if (x.muscle) x.mesh.material = x.muscle === m ? active : idle;
  draw();
  render();
}

function render() {
  const t = UI[lang];
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  $('lang').textContent = lang === 'ar' ? 'EN' : 'ع';
  $('title').textContent = data.title[lang];
  $('explain').textContent = data.explain[lang];
  $('flags').textContent = data.redFlags[lang];
  $('exTitle').textContent = t.ex;
  $('doseLabel').textContent = t.dose;
  $('share').textContent = t.share;
  $('exercises').replaceChildren(...data.exercises.map((e) => Object.assign(document.createElement('li'), { textContent: e[lang] })));
  $('muscles').replaceChildren(...data.muscles.map((m) => {
    const b = Object.assign(document.createElement('button'), { textContent: m[lang], onclick: () => select(m) });
    b.setAttribute('aria-pressed', String(m === picked));
    return b;
  }));
  $('card').innerHTML = picked
    ? `<dl><dt>${t.act}</dt><dd>${picked.action[lang]}</dd><dt>${t.origin}</dt><dd>${picked.origin}</dd><dt>${t.ins}</dt><dd>${picked.insertion}</dd><dt>${t.nerve}</dt><dd>${picked.nerve}</dd><dt>${t.test}</dt><dd>${picked.test}</dd></dl>`
    : '';
}

/** Compose the 3D view + patient explanation into one PNG. */
async function share() {
  draw();
  const src = renderer.domElement;
  const W = 1080, H = Math.round((W * src.height) / src.width);
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const font = '32px system-ui, sans-serif';
  g.font = font;
  const wrap = (text: string) => text.split(' ').reduce<string[]>((lines, w) => {
    const last = lines[lines.length - 1];
    if (last && g.measureText(`${last} ${w}`).width < W - 80) lines[lines.length - 1] = `${last} ${w}`;
    else lines.push(w);
    return lines;
  }, []);
  const dose = ($('dose') as HTMLInputElement).value.trim();
  const lines = [
    data.title[lang], picked ? picked[lang] : '', data.explain[lang], UI[lang].ex,
    ...data.exercises.map((e) => `• ${e[lang]}`), dose,
  ].filter(Boolean).flatMap(wrap);
  c.width = W;
  c.height = H + lines.length * 50 + 60;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, c.height);
  g.drawImage(src, 0, 0, W, H);
  g.fillStyle = '#14232b';
  g.font = font;
  g.direction = lang === 'ar' ? 'rtl' : 'ltr';
  g.textAlign = 'start';
  lines.forEach((l, i) => g.fillText(l, lang === 'ar' ? W - 40 : 40, H + 50 + i * 50));
  const blob = await new Promise<Blob>((ok) => c.toBlob((b) => ok(b!), 'image/png'));
  const file = new File([blob], 'shoulder.png', { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
  } else {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: file.name });
    a.click();
  }
}

async function start() {
  status.textContent = UI[lang].load;
  data = await (await fetch('scenes/shoulder.json')).json();
  render();
  const loader = new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath(`${import.meta.env.BASE_URL}draco/`));
  const gltf = await loader.loadAsync(data.model);
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const name = nameOf(mesh);
    const muscle = data.muscles.find((m) => name.startsWith(`${m.match} muscle`));
    if (muscle) mesh.material = idle;
    else if (/^(Humerus|Scapula|Clavicle)/.test(name)) mesh.material = bone;
    else { mesh.visible = false; return; }
    meshes.push({ mesh, muscle });
  });
  scene.add(gltf.scene);
  const box = new THREE.Box3();
  meshes.forEach((x) => box.expandByObject(x.mesh));
  const center = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length() / 2;
  const dir = camera.position.clone().normalize();
  controls.target.copy(center);
  camera.position.copy(center).addScaledVector(dir, radius * 3);
  controls.update();
  draw();
  status.textContent = '';
}

// Tap (not drag) on a muscle selects it.
let down = [0, 0];
renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
  const r = renderer.domElement.getBoundingClientRect();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const hit = ray.intersectObjects(meshes.map((x) => x.mesh))[0];
  const found = meshes.find((x) => x.mesh === hit?.object);
  if (found?.muscle) select(found.muscle);
});
$('lang').onclick = () => { lang = lang === 'ar' ? 'en' : 'ar'; render(); };
$('share').onclick = () => void share();
start().catch(() => { status.textContent = UI[lang].fail; });
