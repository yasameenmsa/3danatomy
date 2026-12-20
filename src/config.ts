/**
 * Model/layer registry.
 *
 * One GLB per anatomical system (progressive loading): a layer is fetched
 * only when the user toggles it on, and fully disposed when toggled off.
 *
 * Drop the real production models in `public/models/` with these names
 * (desktop = full quality, `-lite` = mobile LOD from `npm run optimize`),
 * or point a layer at any URL / local file from the UI.
 * Keep hashed filenames in production so `_headers` can mark them immutable.
 */
export type LayerId = 'skeleton' | 'muscles' | 'nerves' | 'vessels';

export interface LayerDef {
  id: LayerId;
  labelAr: string;
  labelEn: string;
  /** Full-quality model (desktop). */
  desktop: string;
  /** Simplified mobile LOD (~0.3 triangle ratio, Meshopt + WebP ≤1024px). */
  mobile: string;
  defaultOn: boolean;
}

export const LAYERS: LayerDef[] = [
  {
    id: 'skeleton',
    labelAr: 'الهيكل العظمي',
    labelEn: 'Skeleton',
    desktop: 'models/skeleton.glb',
    mobile: 'models/skeleton-lite.glb',
    defaultOn: true,
  },
  {
    id: 'muscles',
    labelAr: 'العضلات',
    labelEn: 'Muscles',
    desktop: 'models/muscles.glb',
    mobile: 'models/muscles-lite.glb',
    defaultOn: false,
  },
  {
    id: 'nerves',
    labelAr: 'الأعصاب',
    labelEn: 'Nerves',
    desktop: 'models/nerves.glb',
    mobile: 'models/nerves-lite.glb',
    defaultOn: false,
  },
  {
    id: 'vessels',
    labelAr: 'الأوعية الدموية',
    labelEn: 'Vessels',
    desktop: 'models/vessels.glb',
    mobile: 'models/vessels-lite.glb',
    defaultOn: false,
  },
];

export const layerById = (id: LayerId): LayerDef => LAYERS.find((l) => l.id === id)!;
