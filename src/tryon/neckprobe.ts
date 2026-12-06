// Measures each person's neck from the segmentation mask, so the chain sits
// where the neck actually meets the collar and spans the real neck width.
//
// Starting just under the mouth, we walk down toward the shoulders. On each
// step we measure how wide the run of neck skin is. The neck ends where the
// skin meets clothing (a collar), widens into bare shoulders, or narrows into
// the V of an open shirt. If no neck skin is visible (turtleneck, full beard,
// long hair) we return null and the body-proportion estimate is used instead,
// except a beard resting on a collar: then the chain rests on the collar just
// under the beard, centred on it.
import { LM, type Landmark } from './tracking';

export const SEG = { background: 0, hair: 1, bodySkin: 2, faceSkin: 3, clothes: 4, other: 5 } as const;

export interface SegFrame {
  labels: Uint8Array;
  width: number;
  height: number;
}

/** Neck edges at the base of the neck, in normalized source coordinates. */
export interface NeckProbe {
  left: { x: number; y: number };
  right: { x: number; y: number };
  /** No neck skin seen: the edges are on the collar under a beard/chin. */
  collar?: boolean;
}

export function probeNeck(seg: SegFrame, lm: Landmark[]): NeckProbe | null {
  const { labels, width: W, height: H } = seg;
  const m1 = lm[LM.mouthLeft];
  const m2 = lm[LM.mouthRight];
  const s1 = lm[LM.leftShoulder];
  const s2 = lm[LM.rightShoulder];
  if (!m1 || !m2 || !s1 || !s2 || m1.v < 0.4 || m2.v < 0.4) return null;

  // Work in mask pixels.
  const mouth = { x: ((m1.x + m2.x) / 2) * W, y: ((m1.y + m2.y) / 2) * H };
  const sh = { x: ((s1.x + s2.x) / 2) * W, y: ((s1.y + s2.y) / 2) * H };
  const sw = Math.hypot((s1.x - s2.x) * W, (s1.y - s2.y) * H);
  const dx = sh.x - mouth.x;
  const dy = sh.y - mouth.y;
  const len = Math.hypot(dx, dy);
  if (len < 4 || sw < 8) return null;
  const down = { x: dx / len, y: dy / len };
  const across = { x: -down.y, y: down.x };

  const at = (x: number, y: number) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= W || yi >= H) return -1;
    return labels[yi * W + xi];
  };
  /** Distance to the edge of the skin run along ±across from a point. */
  const reach = (x: number, y: number, dir: 1 | -1, max: number, want: number = SEG.bodySkin) => {
    let d = 0;
    let gap = 0;
    for (; d < max; d += 1) {
      const l = at(x + across.x * d * dir, y + across.y * d * dir);
      if (l === want) gap = 0;
      else if (++gap > 2) return d - gap; // tolerate tiny holes in the mask
    }
    return d;
  };

  const steps = 48;
  const maxHalf = sw * 0.32;
  let neckWidth = 0; // widest neck run seen so far
  let found = false;
  let base: { cx: number; cy: number; l: number; r: number } | null = null;
  const faceRows: { cx: number; cy: number; l: number; r: number }[] = [];
  let collar: { cx: number; cy: number; face: { l: number; r: number } } | null = null;
  // From a little below the mouth to just past the shoulder line.
  for (let i = 0; i <= steps; i++) {
    const t = 0.2 + (i / steps) * 1.0;
    const cx = mouth.x + dx * t;
    const cy = mouth.y + dy * t;
    const label = at(cx, cy);
    if (label === SEG.hair || label === SEG.faceSkin) {
      if (found) break; // hair below the neck: long hair falling in front
      // still in the beard / chin: remember how wide the face is here
      if (label === SEG.faceSkin) {
        const fl = reach(cx, cy, -1, sw * 0.4, SEG.faceSkin);
        const fr = reach(cx, cy, 1, sw * 0.4, SEG.faceSkin);
        faceRows.push({ cx, cy, l: fl, r: fr });
      }
      continue;
    }
    if (label !== SEG.bodySkin) {
      if (found) break; // skin ended: collar
      // A beard (or chin) resting straight on the collar: no neck skin shows.
      // The chain then lies on the collar just under the beard.
      if (label === SEG.clothes && faceRows.length && !collar) collar = { cx, cy, face: faceRows.slice(-3, -2)[0] ?? faceRows[0] };
      continue;
    }
    const l = reach(cx, cy, -1, maxHalf);
    const r = reach(cx, cy, 1, maxHalf);
    const w = l + r;
    if (w >= maxHalf * 1.9) {
      if (found) break; // widening into bare shoulders
      continue;
    }
    if (found && w < neckWidth * 0.55) break; // narrowing into an open-shirt V
    found = true;
    neckWidth = Math.max(neckWidth, w);
    base = { cx, cy, l, r };
  }
  if (!base || neckWidth < sw * 0.08) {
    if (!collar) return null;
    // The neck under a beard is a little narrower than the beard's bottom.
    const fw = collar.face.l + collar.face.r;
    if (fw < sw * 0.2 || fw > sw * 0.6) return null;
    const half = fw * 0.42;
    const off = (collar.face.r - collar.face.l) / 2;
    const cx = collar.cx + across.x * off;
    const cy = collar.cy + across.y * off;
    return {
      left: { x: (cx - across.x * half) / W, y: (cy - across.y * half) / H },
      right: { x: (cx + across.x * half) / W, y: (cy + across.y * half) / H },
      collar: true,
    };
  }

  // Use the neck width measured a little above the base (the base row can be
  // clipped by the collar), centred on the base row.
  const half = neckWidth / 2;
  const mid = (base.r - base.l) / 2; // offset of the skin run's centre from the probe line
  const cx = base.cx + across.x * mid;
  const cy = base.cy + across.y * mid;
  return {
    left: { x: (cx - across.x * half) / W, y: (cy - across.y * half) / H },
    right: { x: (cx + across.x * half) / W, y: (cy + across.y * half) / H },
  };
}
