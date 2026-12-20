import * as THREE from 'three';

const bone = (
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  x = 0, y = 0, z = 0,
  rx = 0, ry = 0, rz = 0,
): THREE.Mesh => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  return m;
};

/**
 * Instant lightweight placeholder (a few hundred triangles, zero network):
 * shown within the first frame so the user never stares at a blank canvas
 * while the real GLB streams in. Disposed as soon as the real skeleton lands.
 */
export function buildPlaceholderSkeleton(): THREE.Group {
  const g = new THREE.Group();
  g.name = '__placeholder_skeleton';
  const mat = new THREE.MeshStandardMaterial({ color: 0xe8dcc3, roughness: 0.9, metalness: 0 });

  // Skull + jaw
  g.add(bone(new THREE.SphereGeometry(0.34, 12, 10), mat, 0, 2.62, 0));
  g.add(bone(new THREE.SphereGeometry(0.26, 10, 8), mat, 0, 2.34, 0.1));
  // Spine
  for (let i = 0; i < 7; i++) {
    g.add(bone(new THREE.CylinderGeometry(0.11, 0.11, 0.16, 8), mat, 0, 2.05 - i * 0.24, 0));
  }
  // Ribcage (3 tori) + pelvis
  for (let i = 0; i < 3; i++) {
    const rib = bone(new THREE.TorusGeometry(0.52 - i * 0.05, 0.045, 6, 20), mat, 0, 1.82 - i * 0.24, 0, Math.PI / 2);
    g.add(rib);
  }
  g.add(bone(new THREE.CylinderGeometry(0.5, 0.38, 0.34, 12), mat, 0, 0.62, 0));
  // Arms / legs (mirrored capsules)
  for (const s of [-1, 1]) {
    g.add(bone(new THREE.CapsuleGeometry(0.09, 0.62, 3, 8), mat, s * 0.78, 1.55, 0, 0, 0, s * 0.18));
    g.add(bone(new THREE.CapsuleGeometry(0.07, 0.58, 3, 8), mat, s * 0.92, 0.85, 0, 0, 0, s * 0.1));
    g.add(bone(new THREE.CapsuleGeometry(0.12, 0.7, 3, 8), mat, s * 0.3, 0.05, 0, 0, 0, s * 0.06));
  }
  return g;
}
