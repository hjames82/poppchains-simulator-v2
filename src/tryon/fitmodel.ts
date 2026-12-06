// The trained chain-fit model: given someone's body points, where does a real
// Popp chain sit on them? Learned from the owner's photos of people wearing
// the chains (scripts/train-*.{mjs,py}); weights live in public/fit-model.json.
//
// Everything is measured in the person's own "body frame" so the model doesn't
// care where they stand or how big they are in the picture:
//   origin = middle of the shoulders, x = across the shoulders (screen-right
//   when upright), y = up (toward the head), unit = body size S.
// Only points the iPhone (Apple Vision) also gives are used: nose, eye centres,
// ears, shoulders, hips. No other imports: scripts load this file directly.

export interface Pt3 {
  x: number;
  y: number;
  v: number;
}

/** World coordinates: x right, y UP (as the 3D overlay uses), in pixels. */
export interface BodyFrame {
  ox: number;
  oy: number;
  /** across (unit vector) */
  sx: number;
  sy: number;
  /** up (unit vector) */
  ux: number;
  uy: number;
  /** body size in pixels */
  S: number;
}

const NOSE = 0, LEYE = 2, REYE = 5, LEAR = 7, REAR = 8, LSH = 11, RSH = 12, LHIP = 23, RHIP = 24;

export function bodyFrame(lm: Pt3[]): BodyFrame | null {
  const l = lm[LSH], r = lm[RSH], n = lm[NOSE];
  if (!l || !r || !n) return null;
  const ox = (l.x + r.x) / 2, oy = (l.y + r.y) / 2;
  const ax = r.x - l.x, ay = r.y - l.y;
  const sw = Math.hypot(ax, ay);
  if (sw < 1) return null;
  let ux = -ay / sw, uy = ax / sw;
  if (ux * (n.x - ox) + uy * (n.y - oy) < 0) (ux = -ux), (uy = -uy);
  const sx = uy, sy = -ux;
  const head = Math.hypot(n.x - ox, n.y - oy);
  const le = lm[LEYE], re = lm[REYE];
  const eye = le && re && le.v > 0.4 && re.v > 0.4 ? Math.hypot(le.x - re.x, le.y - re.y) * 5.5 : 0;
  const S = Math.max(sw, head * 1.6, eye);
  return { ox, oy, sx, sy, ux, uy, S };
}

export const toBody = (f: BodyFrame, x: number, y: number) => ({
  a: ((x - f.ox) * f.sx + (y - f.oy) * f.sy) / f.S,
  u: ((x - f.ox) * f.ux + (y - f.oy) * f.uy) / f.S,
});
export const fromBody = (f: BodyFrame, a: number, u: number) => ({
  x: f.ox + (f.sx * a + f.ux * u) * f.S,
  y: f.oy + (f.sy * a + f.uy * u) * f.S,
});

/** The numbers the model looks at (fixed order; the weights file names them). */
export function features(lm: Pt3[], f: BodyFrame): number[] {
  const out: number[] = [];
  const add = (i: number, minV: number) => {
    const p = lm[i];
    const seen = p && p.v >= minV ? 1 : 0;
    const b = seen ? toBody(f, p.x, p.y) : { a: 0, u: 0 };
    out.push(b.a, b.u, seen);
  };
  add(NOSE, 0);
  add(LEYE, 0.4);
  add(REYE, 0.4);
  add(LEAR, 0.4);
  add(REAR, 0.4);
  add(LHIP, 0.5);
  add(RHIP, 0.5);
  const l = lm[LSH], r = lm[RSH];
  out.push(Math.hypot(r.x - l.x, r.y - l.y) / f.S); // shoulder width vs body size: turned sideways
  out.push(f.uy); // how upright (1) / tilted (camera roll, leaning)
  return out;
}

export const FEATURE_NAMES = [
  ...['nose', 'eyeL', 'eyeR', 'earL', 'earR', 'hipL', 'hipR'].flatMap((n) => [`${n}.a`, `${n}.u`, `${n}.seen`]),
  'shoulderW',
  'upright',
];

/** Outputs: left neck point, right neck point, lowest point (body frame, a/u each). */
export const TARGET_NAMES = ['L.a', 'L.u', 'R.a', 'R.u', 'B.a', 'B.u'];

export interface FitModelFile {
  version: number;
  trainedAt: string;
  people: number;
  features: string[];
  targets: string[];
  /** feature standardisation */
  mean: number[];
  std: number[];
  /** layers: y = act(W·x + b); W is [out][in] */
  layers: { W: number[][]; b: number[]; act: 'tanh' | 'relu' | 'linear' }[];
  /** held-out error (fraction of body size) of the model and of the old rules */
  heldOut?: { model: number; rules: number };
  /** typical chain length in the photos, inches */
  photoLengthIn?: number;
}

export function runModel(m: FitModelFile, x: number[]): number[] {
  let h = x.map((v, i) => (v - m.mean[i]) / (m.std[i] || 1));
  for (const L of m.layers) {
    h = L.W.map((row, o) => {
      let s = L.b[o];
      for (let i = 0; i < row.length; i++) s += row[i] * h[i];
      return L.act === 'tanh' ? Math.tanh(s) : L.act === 'relu' ? Math.max(0, s) : s;
    });
  }
  return h;
}

/** Predicted chain points in world coordinates, or null. */
export function predictChain(m: FitModelFile, lm: Pt3[]) {
  const f = bodyFrame(lm);
  if (!f) return null;
  const y = runModel(m, features(lm, f));
  const L = fromBody(f, y[0], y[1]);
  const R = fromBody(f, y[2], y[3]);
  const B = fromBody(f, y[4], y[5]);
  return { L, R, B, frame: f };
}
