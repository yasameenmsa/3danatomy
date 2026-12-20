export type Tier = 'mobile' | 'desktop';

export interface LodDecision {
  tier: Tier;
  /** Human-readable reasons, shown in the UI so QA can verify the pick. */
  reasons: string[];
  pixelRatioCap: number;
  antialias: boolean;
}

/**
 * Pick the mobile LOD on anything that is not clearly a strong device.
 * iOS Safari kills tabs at a few hundred MB, so defaulting to "light"
 * on touch devices is the safe side; a strong desktop still gets full quality.
 */
export function pickLod(): LodDecision {
  const reasons: string[] = [];
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean; effectiveType?: string };
  };

  let weak = false;
  const coarse = matchMedia('(pointer: coarse)').matches;
  if (coarse) { weak = true; reasons.push('شاشة لمس'); }
  if (nav.hardwareConcurrency && nav.hardwareConcurrency <= 4) {
    weak = true; reasons.push(`أنوية ≤4 (${nav.hardwareConcurrency})`);
  }
  if (nav.deviceMemory && nav.deviceMemory <= 4) {
    weak = true; reasons.push(`RAM ≤4GB (${nav.deviceMemory}GB)`);
  }
  if (nav.connection?.saveData) { weak = true; reasons.push('Save-Data'); }
  const et = nav.connection?.effectiveType;
  if (et && et !== '4g') { weak = true; reasons.push(`اتصال ${et}`); }
  if (Math.min(screen.width, screen.height) < 820) { weak = true; reasons.push('شاشة صغيرة'); }

  return weak
    ? { tier: 'mobile', reasons, pixelRatioCap: 1.5, antialias: false }
    : { tier: 'desktop', reasons: ['جهاز قوي — جودة كاملة'], pixelRatioCap: 2, antialias: true };
}
