// Photo-booth backgrounds ("Scenes"). Every scene is original artwork drawn
// by a small GPU program each frame (so lights can twinkle and confetti can
// fall) — no stock photos. Scenes that show the Popp Chains name get it from
// a canvas texture (see logoTexture in background.ts).
//
// Each scene is a GLSL function `vec3 sceneN(vec2 uv, float A, float t)`:
//   uv = 0..1 across the picture (y up), A = width / height, t = seconds.
// It returns LINEAR colour (the compositor converts to screen colour).

export interface SceneDef {
  id: string;
  name: string;
  sub: string;
  /** Moves over time (re-rendered every frame). */
  animated: boolean;
  /** Uses the Popp Chains wordmark texture. */
  logo?: 'wall' | 'mark';
  /** The real room, blurred (portrait mode) — not a drawn scene. */
  room?: boolean;
  /**
   * Colour grade for the people so they sit in the scene: multiplies their
   * colour (linear). Night scenes darken and cool, sunset warms.
   */
  match: [number, number, number];
  /** Light wrap strength: how much the scene's light spills round people's edges. */
  wrap: number;
  /** How much the light around each person in the scene tints and dims them (0..1). */
  relight?: number;
}

export const SCENES: SceneDef[] = [
  { id: 'stadium', name: 'Stadium', sub: 'Night lights', animated: true, match: [0.85, 0.9, 1.0], wrap: 0.55, relight: 0.15 },
  { id: 'gold', name: 'Gold Room', sub: 'Popp Chains', animated: true, logo: 'mark', match: [1.04, 1.0, 0.9], wrap: 0.5, relight: 0.3 },
  { id: 'neon', name: 'Neon City', sub: 'Rainy night', animated: true, logo: 'mark', match: [0.92, 0.88, 1.0], wrap: 0.7, relight: 0.45 },
  { id: 'party', name: 'Confetti', sub: 'Party time', animated: true, match: [0.96, 0.88, 0.96], wrap: 0.5, relight: 0.3 },
  { id: 'beach', name: 'Sunset', sub: 'Beach', animated: true, match: [1.06, 0.98, 0.9], wrap: 0.6, relight: 0.35 },
  { id: 'press', name: 'Red Carpet', sub: 'Press wall', animated: true, logo: 'wall', match: [1.03, 1.01, 0.99], wrap: 0.25, relight: 0.1 },
  { id: 'podium', name: 'Podium', sub: 'Champions', animated: true, logo: 'mark', match: [0.95, 0.92, 0.88], wrap: 0.45, relight: 0.3 },
  { id: 'arena', name: 'Arena', sub: 'Big screen', animated: true, logo: 'mark', match: [0.9, 0.9, 0.98], wrap: 0.5, relight: 0.25 },
  { id: 'goldrain', name: 'Gold Rain', sub: 'Glitter', animated: true, match: [1.0, 0.95, 0.86], wrap: 0.55, relight: 0.35 },
  { id: 'studio', name: 'Studio', sub: 'Pro photo', animated: false, match: [1.0, 1.0, 1.0], wrap: 0.3, relight: 0.1 },
  { id: 'blur', name: 'Portrait', sub: 'Blurred room', animated: false, room: true, match: [1.0, 1.0, 1.0], wrap: 0.35, relight: 0 },
];

/** Shared helpers + every scene function + a dispatcher `vec3 drawScene(int id, …)`. */
export const SCENE_GLSL = /* glsl */ `
uniform sampler2D uLogo;
uniform float uLogoAspect;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s;
}

// Out-of-focus lights: one disc per grid cell (some cells empty), soft edge,
// slightly brighter rim like a real lens. p in "height units".
vec3 bokeh(vec2 p, float cell, float size, float density, float seed, vec3 ca, vec3 cb, float t, float twinkle) {
  vec2 g = p / cell;
  vec2 id = floor(g);
  vec3 acc = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 cid = id + vec2(float(x), float(y));
    vec2 h = hash22(cid + seed);
    if (hash12(cid * 1.37 + seed) > density) continue;
    vec2 c = (cid + 0.5 + (h - 0.5) * 0.9) * cell;
    float r = size * cell * (0.45 + 0.55 * h.x);
    float d = length(p - c);
    float disc = smoothstep(r, r * 0.86, d);
    disc *= 0.7 + 0.3 * smoothstep(r * 0.5, r * 0.95, d);
    float tw = 1.0 - twinkle * (0.5 + 0.5 * sin(t * (0.6 + 1.7 * h.y) + h.x * 40.0));
    acc += mix(ca, cb, h.y) * disc * tw;
  }
  return acc;
}

float logoMask(vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  return texture2D(uLogo, uv).r;
}

// ---------------------------------------------------------------- stadium
vec3 floodlight(vec2 p, vec2 c, vec2 half_, float t, float seed) {
  // A bank of lamps: a bright grid inside a rounded box + wide glow + flare.
  vec2 q = p - c;
  vec2 d2 = abs(q) - half_;
  float box = length(max(d2, 0.0)) + min(max(d2.x, d2.y), 0.0);
  vec2 cell = half_ * 2.0 / vec2(6.0, 3.0);
  vec2 g = (q + half_) / cell;
  vec2 f = fract(g) - 0.5;
  float lamp = smoothstep(0.42, 0.18, length(f)) * step(box, 0.0);
  float flick = 0.94 + 0.06 * sin(t * 7.0 + seed * 9.0 + floor(g.x) * 3.1 + floor(g.y) * 5.7);
  vec3 warm = vec3(1.0, 0.93, 0.82);
  vec3 col = warm * lamp * 5.0 * flick;
  col += warm * exp(-max(box, 0.0) * 45.0) * 1.2;                  // tight halo
  col += vec3(0.75, 0.85, 1.0) * exp(-max(box, 0.0) * 7.0) * 0.05; // wide haze
  // horizontal lens streak
  col += vec3(0.6, 0.75, 1.0) * exp(-abs(q.y) * 120.0) * exp(-abs(q.x) * 4.0) * 0.25;
  return col;
}

vec3 sceneStadium(vec2 uv, float A, float t) {
  vec2 p = vec2((uv.x - 0.5) * A, uv.y);
  // night sky with haze lit from the lights
  vec3 col = mix(vec3(0.010, 0.018, 0.045), vec3(0.002, 0.004, 0.012), smoothstep(0.3, 1.0, uv.y));
  col += vec3(0.008, 0.012, 0.025) * fbm(p * 2.0 + vec2(t * 0.02, 0.0)) * smoothstep(0.4, 0.85, uv.y);
  // upper stands silhouette (curved rim)
  float rim = 0.58 + 0.04 * cos(p.x * 1.6);
  float stands = smoothstep(rim + 0.005, rim - 0.005, uv.y) * smoothstep(0.16, 0.2, uv.y);
  vec3 standCol = vec3(0.004, 0.005, 0.01) + vec3(0.008, 0.009, 0.014) * fbm(p * vec2(40.0, 60.0));
  // tiers
  standCol *= 0.8 + 0.2 * smoothstep(0.3, 0.7, fract(uv.y * 22.0));
  col = mix(col, standCol, stands);
  // the crowd: phone lights and camera flashes, out of focus
  vec3 crowd = bokeh(p, 0.035, 0.32, 0.55, 3.0, vec3(1.0, 0.85, 0.6), vec3(0.55, 0.7, 1.0), t, 0.8) * 0.07;
  crowd += bokeh(p + 0.3, 0.06, 0.38, 0.35, 11.0, vec3(1.0, 0.95, 0.9), vec3(1.0, 0.6, 0.4), t * 1.3, 0.9) * 0.06;
  // camera flashes: a few cells pop brightly for a moment
  vec2 fc = floor(p / 0.09);
  float fr = hash12(fc + floor(t * 1.5) * 0.731);
  float flash = step(0.965, fr) * smoothstep(0.035, 0.0, length(fract(p / 0.09) - 0.5) * 0.09) * (1.0 - fract(t * 1.5));
  crowd += vec3(1.0) * flash * 1.5;
  col += crowd * stands;
  // field (blurred) glowing green under the lights, with line hints
  float field = smoothstep(0.2, 0.12, uv.y);
  vec3 grass = vec3(0.012, 0.075, 0.018) * (0.8 + 0.4 * fbm(p * vec2(3.0, 12.0)));
  grass *= 0.85 + 0.15 * step(0.5, fract(p.x * 3.0 + 0.5 / (0.05 + 0.2 - uv.y)));
  col = mix(col, grass, field);
  // floodlight banks on the rim
  col += floodlight(p, vec2(-0.62 * A * 0.5 - 0.1, 0.82), vec2(0.075, 0.03), t, 1.0);
  col += floodlight(p, vec2(-0.2 * A * 0.5, 0.88), vec2(0.06, 0.025), t, 2.0);
  col += floodlight(p, vec2(0.2 * A * 0.5, 0.88), vec2(0.06, 0.025), t, 3.0);
  col += floodlight(p, vec2(0.62 * A * 0.5 + 0.1, 0.82), vec2(0.075, 0.03), t, 4.0);
  // light beams falling into the bowl
  float beams = 0.0;
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float lx = (fi < 1.5 ? -1.0 : 1.0) * (fi == 0.0 || fi == 3.0 ? 0.62 * A * 0.5 + 0.1 : 0.2 * A * 0.5);
    float ly = (fi == 0.0 || fi == 3.0) ? 0.82 : 0.88;
    vec2 d = p - vec2(lx, ly);
    float ang = abs(atan(d.x, -d.y) + lx * 0.6);
    beams += smoothstep(0.35, 0.0, ang) * smoothstep(0.0, 0.5, -d.y) * 0.012;
  }
  col += vec3(0.7, 0.8, 1.0) * beams * (0.8 + 0.2 * fbm(p * 3.0 + t * 0.1));
  return col;
}

// ---------------------------------------------------------------- gold room
vec3 sceneGold(vec2 uv, float A, float t) {
  vec2 p = vec2((uv.x - 0.5) * A, uv.y - 0.5);
  float r = length(p * vec2(0.8, 1.0));
  // warm gold backdrop: bright centre falling to deep bronze
  vec3 hi = vec3(0.8, 0.48, 0.16);
  vec3 lo = vec3(0.06, 0.025, 0.006);
  vec3 col = mix(hi, lo, smoothstep(0.0, 0.95, r));
  // soft silk folds
  float folds = sin(p.x * 9.0 + fbm(p * 2.0) * 3.0) * 0.5 + 0.5;
  col *= 0.82 + 0.18 * folds;
  col *= 0.9 + 0.2 * fbm(p * 6.0 + 3.0);
  // diagonal sheen
  col += vec3(1.0, 0.8, 0.45) * 0.08 * smoothstep(0.25, 0.0, abs(p.x * 0.7 + p.y - 0.15));
  // the Popp Chains wordmark, embossed in gold near the top
  float lw = 0.42 * A;
  vec2 lu = vec2(p.x / lw + 0.5, (uv.y - 0.88) / (lw / uLogoAspect) + 0.5);
  float m = logoMask(lu);
  float mx = logoMask(lu + vec2(0.0015, -0.006));
  vec3 gold = vec3(1.0, 0.78, 0.38);
  col = mix(col, col * 0.55, mx * 0.7);      // shadow
  col = mix(col, gold * 1.6, m);             // letters
  // drifting gold sparkles, out of focus
  vec2 drift = vec2(t * 0.012, t * 0.02);
  col += bokeh(p + drift, 0.09, 0.3, 0.3, 5.0, vec3(1.0, 0.75, 0.35), vec3(1.0, 0.9, 0.6), t, 0.6) * 0.18;
  col += bokeh(p * 1.7 - drift * 1.6, 0.05, 0.25, 0.25, 9.0, vec3(1.0, 0.8, 0.45), vec3(0.9, 0.6, 0.25), t, 0.7) * 0.12;
  return col;
}

// ---------------------------------------------------------------- neon city
// A rainy city street at night shot on a fast lens: everything behind the
// people is out of focus (big soft discs of light), neon signs glow through
// haze, car lights streak past, and the wet road mirrors it all.

// A lens-like out-of-focus highlight: soft six-sided disc, brighter rim,
// faint colour fringe. q = position relative to the centre, r = radius.
vec3 lensDisc(vec2 q, float r, vec3 col) {
  vec2 a = abs(q);
  float hex = max(a.x * 0.866 + a.y * 0.5, a.y);
  float d = mix(length(q), hex, 0.35) / r;
  float disc = smoothstep(1.0, 0.9, d);
  float rim = smoothstep(0.65, 0.97, d) * disc;
  vec3 fringe = vec3(smoothstep(1.02, 0.92, d), disc, smoothstep(0.98, 0.86, d));
  return col * (fringe * 0.75 + rim * 0.45);
}
// a field of out-of-focus lights in one depth layer
vec3 cityBokeh(vec2 p, float cell, float size, float density, float seed, float t, float yLo, float yHi) {
  vec2 g = p / cell;
  vec2 id = floor(g);
  vec3 acc = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 cid = id + vec2(float(x), float(y));
    vec2 h = hash22(cid + seed);
    if (hash12(cid * 1.37 + seed) > density) continue;
    vec2 c = (cid + 0.5 + (h - 0.5) * 0.95) * cell;
    if (c.y < yLo || c.y > yHi) continue;
    // most lights are dim, a few are bright; they crowd round the building rows
    float b = pow(h.y, 2.5) * exp(-pow((c.y - yLo - 0.18) / 0.3, 2.0));
    float k = hash12(cid + seed * 3.1);
    vec3 col = k < 0.34 ? vec3(1.0, 0.62, 0.3) : k < 0.55 ? vec3(1.0, 0.25, 0.62) : k < 0.75 ? vec3(0.25, 0.75, 1.0) : k < 0.88 ? vec3(0.62, 0.38, 1.0) : vec3(1.0, 0.92, 0.82);
    float r = size * cell * (0.55 + 0.45 * h.x);
    float tw = 0.75 + 0.25 * sin(t * (0.3 + 0.6 * h.y) + h.x * 30.0);
    acc += lensDisc(p - c, r, col) * tw * b;
  }
  return acc;
}
// soft glowing neon tube in the shape of a rounded rectangle outline
float neonTube(vec2 p, vec2 c, vec2 hs, float rad, float blur) {
  vec2 q = abs(p - c) - hs + rad;
  float d = abs(length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad);
  return exp(-d / blur);
}
// every light source in the street (used for the scene and its reflection)
vec3 neonLights(vec2 p, float y, float A, float t, float hz) {
  vec3 col = vec3(0.0);
  // far city: a soft glow of countless windows
  float far = smoothstep(hz - 0.02, hz + 0.08, y) * smoothstep(0.85, hz + 0.1, y);
  float win = fbm(vec2(p.x * 7.0, y * 9.0) + 3.0);
  col += mix(vec3(0.9, 0.45, 0.25), vec3(0.35, 0.45, 1.0), smoothstep(0.3, 0.7, fbm(p * 1.3 + 9.0))) * smoothstep(0.5, 0.85, win) * far * 0.12;
  // three depth layers of out-of-focus lights: small/far to big/near
  col += cityBokeh(p + vec2(t * 0.004, 0.0), 0.04, 0.4, 0.5, 2.0, t, hz - 0.02, 0.8) * 0.9;
  col += cityBokeh(p * 0.8 + vec2(5.0 - t * 0.006, 0.0), 0.085, 0.48, 0.3, 7.0, t, hz, 0.95) * 0.7;
  col += cityBokeh(p * 0.6 + vec2(11.0, 0.3), 0.17, 0.55, 0.16, 13.0, t, hz + 0.05, 1.2) * 0.35;
  // neon signs on the buildings, glowing through the haze: a big POPP CHAINS
  // sign (the wordmark, soft and out of focus) and a few plain tubes
  float side = 0.5 * A;
  float fl = step(0.06, fract(sin(floor(t * 7.0)) * 43758.5)) * 0.25 + 0.75; // rare flicker
  vec2 sc = vec2(-side * 0.55, 0.8);
  float sw = 0.36 * A * 0.5;
  vec2 su = vec2((p.x - sc.x) / sw + 0.5, (y - sc.y) / (sw / uLogoAspect) + 0.5);
  if (su.x > -0.3 && su.x < 1.3 && su.y > -0.8 && su.y < 1.8) {
    float core = texture2D(uLogo, su, 2.0).r;
    float glow = texture2D(uLogo, su, 4.0).r;
    // the glow fades out round the sign (never a visible box)
    vec2 e = max(abs(su - 0.5) - vec2(0.42, 0.2), 0.0);
    col += vec3(1.0, 0.22, 0.6) * (core * 1.2 + glow * 0.6 * exp(-dot(e, e) * 30.0)) * fl;
  }
  col += vec3(0.2, 0.85, 1.0) * (neonTube(p, vec2(side - 0.22, 0.72), vec2(0.03, 0.13), 0.02, 0.02) * 0.4 + neonTube(p, vec2(side - 0.22, 0.72), vec2(0.03, 0.13), 0.02, 0.1) * 0.06);
  col += vec3(1.0, 0.55, 0.15) * (neonTube(p, vec2(side - 0.5, 0.6), vec2(0.07, 0.022), 0.02, 0.02) * 0.3 + neonTube(p, vec2(side - 0.5, 0.6), vec2(0.07, 0.022), 0.02, 0.09) * 0.05);
  // car lights streaking past at street level (long exposure)
  // (broken into separate cars, soft like the rest of the background)
  float lane1 = exp(-abs(y - hz - 0.012) * 180.0);
  float lane2 = exp(-abs(y - hz - 0.028) * 150.0);
  col += vec3(1.0, 0.12, 0.06) * lane1 * smoothstep(0.6, 0.85, vnoise(vec2(p.x * 3.0 + t * 0.9, 1.0))) * 0.35;
  col += vec3(1.0, 0.85, 0.65) * lane2 * smoothstep(0.62, 0.9, vnoise(vec2(p.x * 2.5 - t * 1.2, 7.0))) * 0.25;
  return col;
}
vec3 sceneNeon(vec2 uv, float A, float t) {
  vec2 p = vec2((uv.x - 0.5) * A, uv.y);
  float hz = 0.3; // where the road meets the buildings
  // night sky lit from below by the city
  vec3 col = mix(vec3(0.07, 0.03, 0.11), vec3(0.006, 0.008, 0.025), smoothstep(hz, 1.0, uv.y));
  // soft dark building masses (out of focus)
  float bh = 0.62 + 0.18 * vnoise(vec2(p.x * 2.2, 3.0)) + 0.1 * vnoise(vec2(p.x * 6.0, 9.0));
  float bm = smoothstep(bh + 0.05, bh - 0.05, uv.y);
  col = mix(col, vec3(0.012, 0.01, 0.022), bm * 0.85);
  vec3 lights = neonLights(p, uv.y, A, t, hz);
  // haze: the air glows with the neon near the street
  float haze = exp(-max(uv.y - hz, 0.0) * 4.0) * (0.75 + 0.25 * fbm(vec2(p.x * 1.5 - t * 0.03, uv.y * 3.0)));
  vec3 hazeCol = mix(vec3(0.5, 0.12, 0.45), vec3(0.12, 0.3, 0.55), smoothstep(-0.6, 0.6, sin(p.x * 1.4 + 0.5)));
  col += hazeCol * haze * 0.045;
  col += lights;
  if (uv.y < hz) {
    // wet road: dark asphalt mirroring the lights, stretched into streaks by ripples
    float dy = hz - uv.y;
    float rip = (vnoise(vec2(p.x * 14.0, dy * 70.0 - t * 1.2)) - 0.5) * 0.012 * (0.3 + dy * 3.0);
    // two taps down the reflection smear it into vertical streaks like a wet road
    vec2 rp = vec2(p.x + rip, hz + dy * 1.3);
    vec3 refl = neonLights(rp + vec2(-0.004, 0.0), rp.y, A, t, hz) * 0.45 + neonLights(rp + vec2(0.004, 0.07), rp.y + 0.07, A, t, hz) * 0.4;
    refl += hazeCol * exp(-dy * 1.6) * 0.06;
    float fres = (0.42 + 0.2 * fbm(vec2(p.x * 2.0, dy * 5.0) + 21.0)) * (1.0 - 0.5 * smoothstep(0.0, hz, dy));
    vec3 asphalt = vec3(0.01, 0.009, 0.012) * (0.8 + 0.4 * fbm(p * 60.0));
    col = asphalt + refl * fres * (0.7 + 0.3 * vnoise(vec2(p.x * 120.0, dy * 6.0)));
    col += hazeCol * exp(-dy * 14.0) * 0.045; // the haze continues down to the road (no hard horizon)
  }
  // falling rain caught in the light (very fine, slanted streaks)
  vec2 rg = vec2(p.x * 90.0 + uv.y * 12.0, uv.y * 7.0 + t * 9.0);
  float drop = step(0.985, hash12(floor(rg))) * smoothstep(0.5, 0.0, abs(fract(rg.x) - 0.5)) * fract(rg.y);
  col += vec3(0.6, 0.65, 0.8) * drop * 0.05 * (0.3 + lights.r + lights.b);
  // lens vignette
  vec2 v = uv - 0.5;
  col *= 1.0 - 0.55 * smoothstep(0.12, 0.75, dot(v, v) * 2.0);
  return col * 0.85;
}

// ---------------------------------------------------------------- confetti party
vec3 confetti(vec2 p, float t, float cell, float seed, float blur) {
  vec3 acc = vec3(0.0);
  // falling: shift the grid upward over time per column
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = p / cell;
    float colId = floor(g.x) + float(x);
    float speed = 0.35 + 0.4 * hash12(vec2(colId, seed));
    vec2 gp = vec2(g.x, g.y + t * speed / cell * 0.12);
    vec2 cid = vec2(colId, floor(gp.y) + float(y));
    vec2 h = hash22(cid + seed);
    if (hash12(cid * 2.1 + seed) > 0.55) continue;
    vec2 c = cid + 0.5 + (h - 0.5) * 0.7;
    c.x += 0.25 * sin(t * (1.0 + h.y) + h.x * 6.0);
    vec2 q = (vec2(gp.x, gp.y) - c);
    float ang = t * (1.5 + 3.0 * h.x) + h.y * 6.28;
    float flip = abs(cos(t * (2.0 + 2.0 * h.y) + h.x * 9.0)); // tumbling
    mat2 R = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
    q = R * q;
    vec2 sz = vec2(0.16, 0.09 * (0.25 + 0.75 * flip));
    vec2 d = abs(q) - sz;
    float box = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
    float m = smoothstep(blur, -blur, box);
    float k = hash12(cid + 7.0);
    vec3 c1 = k < 0.3 ? vec3(1.0, 0.75, 0.2) : k < 0.5 ? vec3(1.0, 0.25, 0.55) : k < 0.7 ? vec3(0.2, 0.8, 1.0) : k < 0.85 ? vec3(0.95, 0.95, 1.0) : vec3(0.6, 0.35, 1.0);
    acc = mix(acc, c1 * (0.6 + 0.6 * flip), m);
  }
  return acc;
}
vec3 sceneParty(vec2 uv, float A, float t) {
  vec2 p = vec2((uv.x - 0.5) * A, uv.y);
  vec3 col = mix(vec3(0.025, 0.004, 0.05), vec3(0.11, 0.01, 0.09), smoothstep(0.0, 1.0, uv.y + 0.2 * sin(p.x)));
  col *= 0.75 + 0.35 * smoothstep(1.1, 0.2, length(vec2(p.x, uv.y - 0.6)));
  // party lights (bokeh)
  col += bokeh(p + vec2(0.0, t * 0.005), 0.14, 0.4, 0.45, 2.0, vec3(1.0, 0.6, 0.2), vec3(1.0, 0.2, 0.6), t, 0.5) * 0.18;
  col += bokeh(p * 1.4 + 3.0, 0.08, 0.35, 0.35, 8.0, vec3(0.3, 0.6, 1.0), vec3(1.0, 0.85, 0.4), t, 0.6) * 0.12;
  // spotlights sweeping
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float a = sin(t * (0.3 + 0.1 * fi) + fi * 2.0) * 0.5;
    vec2 o = vec2((fi - 1.0) * 0.6, 1.05);
    vec2 d = p - o;
    float beam = smoothstep(0.12, 0.0, abs(atan(d.x, -d.y) - a)) * smoothstep(0.0, 0.6, -d.y);
    col += mix(vec3(1.0, 0.3, 0.8), vec3(0.3, 0.7, 1.0), fi * 0.5) * beam * 0.05;
  }
  // confetti: far (soft, small), then near (sharp)
  vec3 cf = confetti(p * 1.0, t, 0.05, 1.0, 0.04);
  col = mix(col, cf * 0.7, step(0.001, dot(cf, vec3(1.0))) * 0.65);
  vec3 cn = confetti(p, t * 1.2, 0.09, 4.0, 0.015);
  col = mix(col, cn, step(0.001, dot(cn, vec3(1.0))));
  return col;
}

// ---------------------------------------------------------------- sunset beach
vec3 sceneBeach(vec2 uv, float A, float t) {
  vec2 p = vec2((uv.x - 0.5) * A, uv.y);
  float hz = 0.36; // horizon
  // sky gradient: gold at the horizon → coral → violet
  float sy = clamp((uv.y - hz) / (1.0 - hz), 0.0, 1.0);
  vec3 sky = mix(vec3(1.0, 0.55, 0.18), vec3(0.95, 0.3, 0.3), smoothstep(0.0, 0.35, sy));
  sky = mix(sky, vec3(0.32, 0.14, 0.42), smoothstep(0.3, 1.0, sy));
  // sun
  vec2 sp = vec2(0.18 * A * 0.5, hz + 0.1);
  float sd = length(p - sp);
  sky += vec3(1.0, 0.85, 0.5) * smoothstep(0.07, 0.06, sd) * 2.5;
  sky += vec3(1.0, 0.55, 0.2) * exp(-sd * 6.0) * 0.9;
  // streaky clouds lit from below
  float cl = fbm(vec2(p.x * 1.5 + t * 0.01, uv.y * 9.0));
  float clouds = smoothstep(0.5, 0.75, cl) * smoothstep(hz + 0.08, hz + 0.3, uv.y);
  sky = mix(sky, mix(vec3(1.0, 0.5, 0.35), vec3(0.45, 0.2, 0.4), sy), clouds * 0.6);
  vec3 col = sky;
  // sea: darker, with a shimmering sun path and moving waves
  if (uv.y < hz) {
    float dy = hz - uv.y;
    vec3 sea = mix(vec3(0.55, 0.22, 0.25), vec3(0.08, 0.05, 0.14), smoothstep(0.0, 0.25, dy));
    float waves = vnoise(vec2(p.x * 8.0 / (dy + 0.05), dy * 60.0 - t * 0.8));
    float path = exp(-abs(p.x - sp.x) * (6.0 - 10.0 * dy)) * smoothstep(0.25, 0.0, dy);
    sea += vec3(1.0, 0.7, 0.35) * path * smoothstep(0.55, 0.9, waves) * 1.4;
    sea += vec3(1.0, 0.5, 0.3) * path * 0.25;
    col = sea;
    // wet sand + gentle foam at the bottom
    float sand = smoothstep(0.17, 0.12, uv.y + 0.015 * sin(p.x * 3.0 + t * 0.6));
    vec3 sandCol = vec3(0.42, 0.24, 0.2) * (0.85 + 0.2 * fbm(p * 30.0));
    float foam = smoothstep(0.01, 0.0, abs(uv.y - 0.15 - 0.015 * sin(p.x * 3.0 + t * 0.6))) * 0.6;
    col = mix(col, sandCol, sand) + vec3(1.0, 0.85, 0.75) * foam;
  }
  // a soft headland on the horizon (out of focus), right side
  float hx = p.x - 0.55 * A * 0.5;
  float hill = hz + 0.055 * exp(-hx * hx * 6.0) * (0.85 + 0.15 * vnoise(vec2(p.x * 12.0, 1.0))) - 0.004;
  float land = smoothstep(hill + 0.004, hill - 0.004, uv.y) * step(hz - 0.002, uv.y);
  col = mix(col, vec3(0.09, 0.03, 0.07), land * 0.9);
  return col;
}

// ---------------------------------------------------------------- press wall
vec3 scenePress(vec2 uv, float A, float t) {
  vec2 p = vec2((uv.x - 0.5) * A, uv.y);
  // white step-and-repeat wall, slightly shaded at the edges
  vec3 wall = vec3(0.86, 0.86, 0.88);
  float light = 1.0 - 0.35 * smoothstep(0.2, 1.1, length(vec2(p.x * 0.8, uv.y - 0.55)));
  // staggered logos
  float s = 0.25;
  vec2 g = p / vec2(s * 2.0, s);
  float row = floor(g.y);
  g.x += mod(row, 2.0) * 0.5;
  vec2 f = fract(g);
  // logo fills 80% of the cell width; the cell is twice as wide as tall
  vec2 lu = vec2((f.x - 0.5) / 0.8 + 0.5, (f.y - 0.5) / (0.8 * 2.0 / uLogoAspect) + 0.5);
  float m = logoMask(lu);
  vec3 ink = mod(row + floor(g.x), 2.0) < 1.0 ? vec3(0.03, 0.03, 0.035) : vec3(0.72, 0.52, 0.2);
  vec3 col = mix(wall, ink, m * 0.92) * light;
  // a hint of floor (red carpet) at the very bottom
  float carpet = smoothstep(0.09, 0.07, uv.y);
  col = mix(col, vec3(0.42, 0.02, 0.04) * (0.8 + 0.3 * fbm(p * 40.0)), carpet);
  // photographers' flashes from off-camera: the wall pops brighter for a moment
  float k = floor(t * 2.2);
  float pop = step(0.6, hash12(vec2(k, 1.0))) * pow(1.0 - fract(t * 2.2), 6.0);
  vec2 fp = vec2((hash12(vec2(k, 2.0)) - 0.5) * A, 0.3 + 0.5 * hash12(vec2(k, 3.0)));
  col += vec3(1.0, 0.98, 0.95) * pop * (0.25 + 0.6 * exp(-length(p - fp) * 3.0));
  return col;
}

// ---------------------------------------------------------------- studio grey
vec3 sceneStudio(vec2 uv, float A, float t) {
  vec2 p = vec2((uv.x - 0.5) * A, uv.y - 0.55);
  // painted canvas backdrop (mottled), lit from behind the subject
  float mott = fbm(p * 2.2 + 5.0) * 0.6 + fbm(p * 7.0) * 0.4;
  vec3 col = vec3(0.18, 0.185, 0.19) * (0.75 + 0.5 * mott);
  col *= 0.55 + 0.75 * exp(-dot(p, p) * 1.6);
  col *= 1.0 - 0.25 * smoothstep(0.6, 1.4, length(p * vec2(0.7, 1.0)));
  return col;
}

// ---------------------------------------------------------------- championship podium
// A dark arena at the trophy moment: spotlights from the roof cut through
// haze onto a three-step podium, a POPP CHAINS banner glows above, and gold
// confetti drifts down.
float beam(vec2 p, vec2 o, float ang, float width) {
  vec2 d = p - o;
  float a = atan(d.x, -d.y) - ang;
  return smoothstep(width, 0.0, abs(a)) * smoothstep(0.0, 0.25, -d.y);
}
vec3 goldFlakes(vec2 p, float t, float cell, float seed, float blur, float speed) {
  vec3 acc = vec3(0.0);
  vec2 g0 = p / cell;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    float colId = floor(g0.x) + float(x);
    float sp = speed * (0.6 + 0.6 * hash12(vec2(colId, seed)));
    vec2 gp = vec2(g0.x, g0.y + t * sp / cell);
    vec2 cid = vec2(colId, floor(gp.y) + float(y));
    if (hash12(cid * 2.3 + seed) > 0.28) continue;
    vec2 h = hash22(cid + seed);
    vec2 c = cid + 0.5 + (h - 0.5) * 0.7;
    c.x += 0.3 * sin(t * (0.8 + h.y) + h.x * 6.0);
    vec2 q = gp - c;
    float ang = t * (1.0 + 2.5 * h.x) + h.y * 6.28;
    float flip = cos(t * (2.0 + 3.0 * h.y) + h.x * 9.0);
    q = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * q;
    vec2 d = abs(q) - vec2(0.13, 0.08 * (0.15 + 0.85 * abs(flip)));
    float box = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
    float m = smoothstep(blur, -blur, box);
    // metallic: bright glints when the flake faces the light
    vec3 gold = mix(vec3(0.55, 0.32, 0.08), vec3(1.0, 0.82, 0.45), 0.5 + 0.5 * flip);
    gold += vec3(1.0, 0.92, 0.7) * pow(max(flip, 0.0), 16.0) * 0.7;
    acc = max(acc, gold * m);
  }
  return acc;
}
vec3 scenePodium(vec2 uv, float A, float t) {
  vec2 p = vec2((uv.x - 0.5) * A, uv.y);
  // dark arena, faint stands with crowd lights far away
  vec3 col = mix(vec3(0.012, 0.012, 0.02), vec3(0.003, 0.003, 0.008), smoothstep(0.2, 1.0, uv.y));
  col += bokeh(p, 0.03, 0.3, 0.45, 41.0, vec3(1.0, 0.85, 0.6), vec3(0.6, 0.7, 1.0), t, 0.7) * 0.03 * smoothstep(0.25, 0.4, uv.y) * smoothstep(0.8, 0.55, uv.y);
  // haze drifting in the air
  float hz = fbm(vec2(p.x * 1.2 + t * 0.02, uv.y * 2.0 - t * 0.01));
  // spotlights from the roof, slowly sweeping, crossing on the podium
  float sweep = sin(t * 0.35) * 0.08;
  float b = 0.0;
  b += beam(p, vec2(-0.55 * A * 0.5, 1.05), -0.42 + sweep, 0.09);
  b += beam(p, vec2(0.55 * A * 0.5, 1.05), 0.42 - sweep, 0.09);
  b += beam(p, vec2(-0.2 * A * 0.5, 1.08), -0.12 - sweep * 0.5, 0.06) * 0.8;
  b += beam(p, vec2(0.2 * A * 0.5, 1.08), 0.12 + sweep * 0.5, 0.06) * 0.8;
  col += vec3(1.0, 0.92, 0.78) * b * (0.05 + 0.1 * hz);
  // a warm pool of light on the stage floor
  col += vec3(1.0, 0.85, 0.6) * exp(-pow(p.x / 0.6, 2.0) - pow((uv.y - 0.14) / 0.12, 2.0)) * 0.12;
  // the podium: three steps, 1st in the middle, numbers in gold
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float cx = (fi - 1.0) * 0.36;
    float top = fi == 1.0 ? 0.26 : (fi == 0.0 ? 0.19 : 0.15);
    float inside = step(abs(p.x - cx), 0.17) * step(uv.y, top);
    if (inside > 0.5) {
      float edge = smoothstep(0.0, 0.012, top - uv.y);
      vec3 face = vec3(0.035, 0.032, 0.03) * (0.7 + 0.6 * exp(-pow((p.x - cx) / 0.2, 2.0)));
      face += vec3(1.0, 0.78, 0.38) * (1.0 - edge) * 0.6; // lit gold top edge
      col = face;
    }
  }
  // POPP CHAINS banner in lights above
  float lw = 0.34 * A;
  vec2 lu = vec2(p.x / lw + 0.5, (uv.y - 0.86) / (lw / uLogoAspect) + 0.5);
  float m = logoMask(lu);
  float glow = lu.x > -0.2 && lu.x < 1.2 && lu.y > -0.5 && lu.y < 1.5 ? texture2D(uLogo, clamp(lu, 0.0, 1.0), 4.0).r : 0.0;
  col += vec3(1.0, 0.8, 0.4) * (m * 1.4 + glow * 0.35);
  // gold confetti: far (soft) and near (sharp)
  col = max(col, goldFlakes(p * 1.6 + 7.0, t, 0.05, 3.0, 0.05, 0.05) * 0.45);
  col = max(col, goldFlakes(p, t * 1.1, 0.085, 9.0, 0.015, 0.08));
  return col;
}

// ---------------------------------------------------------------- golden rain
// Black velvet, a soft gold glow, and gold glitter and streamers falling
// through it, sparkling as they turn.
vec3 sceneGoldRain(vec2 uv, float A, float t) {
  vec2 p = vec2((uv.x - 0.5) * A, uv.y);
  float r = length(vec2(p.x * 0.8, uv.y - 0.55));
  vec3 col = mix(vec3(0.09, 0.055, 0.02), vec3(0.008, 0.005, 0.003), smoothstep(0.0, 0.9, r));
  // out-of-focus glitter (bokeh) in two depths
  col += bokeh(p + vec2(0.0, t * 0.03), 0.07, 0.35, 0.4, 51.0, vec3(1.0, 0.78, 0.35), vec3(1.0, 0.9, 0.6), t, 0.8) * 0.12;
  col += bokeh(p * 0.7 + vec2(3.0, t * 0.05), 0.13, 0.42, 0.25, 57.0, vec3(1.0, 0.7, 0.3), vec3(0.9, 0.6, 0.25), t, 0.6) * 0.08;
  // falling flakes: far, mid, near
  col = max(col, goldFlakes(p * 2.2 + 3.0, t, 0.05, 13.0, 0.06, 0.06) * 0.3);
  col = max(col, goldFlakes(p * 1.3 + 5.0, t, 0.06, 17.0, 0.03, 0.07) * 0.6);
  col = max(col, goldFlakes(p, t, 0.1, 23.0, 0.012, 0.09));
  // fine sparkle twinkles
  vec2 sg = floor(p * 90.0);
  float sp = step(0.996, hash12(sg + floor(t * 6.0)));
  col += vec3(1.0, 0.95, 0.8) * sp * 0.6;
  vec2 v = uv - 0.5;
  col *= 1.0 - 0.4 * smoothstep(0.2, 0.8, dot(v, v) * 2.0);
  return col;
}

// ---------------------------------------------------------------- arena jumbotron
// Inside a packed arena: a big screen hangs above showing the POPP CHAINS
// logo in LED pixels, ribbon boards glow round the bowl, the crowd sparkles.
vec3 sceneArena(vec2 uv, float A, float t) {
  vec2 p = vec2((uv.x - 0.5) * A, uv.y);
  vec3 col = mix(vec3(0.02, 0.025, 0.05), vec3(0.004, 0.005, 0.012), smoothstep(0.3, 1.0, uv.y));
  // seating bowl: tiers curving round, crowd as tiny lights
  float bowl = smoothstep(0.62 + 0.05 * cos(p.x * 2.0), 0.58 + 0.05 * cos(p.x * 2.0), uv.y);
  vec3 crowd = vec3(0.03, 0.026, 0.03) * (0.5 + 1.0 * fbm(p * vec2(60.0, 80.0))) * (0.8 + 0.4 * step(0.5, fract(uv.y * 30.0)));
  crowd += bokeh(p, 0.025, 0.3, 0.5, 61.0, vec3(1.0, 0.9, 0.7), vec3(0.6, 0.75, 1.0), t, 0.9) * 0.05;
  col = mix(col, crowd, bowl);
  // LED ribbon board round the bowl (scrolling gold/white)
  float rb = smoothstep(0.022, 0.014, abs(uv.y - (0.36 + 0.035 * cos(p.x * 2.0))));
  float scroll = step(0.5, fract(p.x * 4.0 - t * 0.3));
  col += mix(vec3(1.0, 0.62, 0.15), vec3(0.85, 0.85, 1.0), scroll) * rb * 0.35;
  col += vec3(1.0, 0.7, 0.3) * exp(-abs(uv.y - (0.36 + 0.035 * cos(p.x * 2.0))) * 40.0) * 0.04; // its glow
  // floor (court) glow at the bottom
  col = mix(col, vec3(0.09, 0.06, 0.035) * (0.8 + 0.3 * fbm(p * vec2(3.0, 20.0))), smoothstep(0.24, 0.18, uv.y));
  // the jumbotron: dark box with an LED screen, swinging gently in focus-pull blur
  vec2 jc = vec2(0.0, 0.83);
  vec2 jh = vec2(0.36 * A * 0.5, 0.11);
  vec2 q = p - jc;
  vec2 d = abs(q) - jh;
  float box = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
  if (box < 0.02) {
    vec2 su = (q + jh) / (jh * 2.0);
    // LED pixels
    vec2 led = fract(su * vec2(160.0, 50.0)) - 0.5;
    float dot_ = smoothstep(0.5, 0.25, length(led));
    float lw = 0.85;
    vec2 lu = vec2((su.x - 0.5) / lw + 0.5, (su.y - 0.5) / (lw * jh.x / jh.y / uLogoAspect) + 0.5);
    float m = logoMask(lu);
    float wave = 0.5 + 0.5 * sin(su.x * 6.0 - t * 2.0);
    vec3 screen = mix(vec3(0.05, 0.03, 0.12), vec3(0.15, 0.05, 0.25), su.y) * (0.7 + 0.3 * wave);
    screen = mix(screen, vec3(1.0, 0.8, 0.35) * (1.2 + 0.2 * sin(t * 3.0)), m);
    col = mix(col, screen * (0.55 + 0.45 * dot_), smoothstep(0.0, -0.004, box));
    col += vec3(0.02) * smoothstep(0.02, 0.0, abs(box)); // frame
  }
  col += vec3(0.6, 0.5, 0.9) * exp(-max(box, 0.0) * 18.0) * 0.06; // the screen lights the air
  // roof spotlights flicking round
  for (int i = 0; i < 2; i++) {
    float fi = float(i);
    col += vec3(0.8, 0.85, 1.0) * beam(p, vec2((fi - 0.5) * 1.2, 1.05), sin(t * 0.5 + fi * 3.0) * 0.5, 0.05) * 0.06;
  }
  return col;
}

vec3 drawScene(int id, vec2 uv, float A, float t) {
  if (id == 0) return sceneStadium(uv, A, t);
  if (id == 1) return sceneGold(uv, A, t);
  if (id == 2) return sceneNeon(uv, A, t);
  if (id == 3) return sceneParty(uv, A, t);
  if (id == 4) return sceneBeach(uv, A, t);
  if (id == 5) return scenePress(uv, A, t);
  if (id == 7) return scenePodium(uv, A, t);
  if (id == 8) return sceneGoldRain(uv, A, t);
  if (id == 9) return sceneArena(uv, A, t);
  return sceneStudio(uv, A, t);
}
`;

/** Index of a drawn scene in drawScene() (room-blur has none). */
export function sceneIndex(id: string) {
  return ['stadium', 'gold', 'neon', 'party', 'beach', 'press', 'studio', 'podium', 'goldrain', 'arena'].indexOf(id);
}
