// Colour filters ("looks") for the whole picture. They run in the same GPU
// pass that draws the camera picture, so they cost almost nothing. The
// jewelry is drawn afterwards and keeps its true colours (a gold chain on a
// black & white picture really stands out).

export interface FilterDef {
  id: string;
  name: string;
  sub: string;
}

export const FILTERS: FilterDef[] = [
  { id: 'film', name: 'Warm Film', sub: 'Golden hour' },
  { id: 'bw', name: 'Black & White', sub: 'Classic' },
  { id: 'broadcast', name: 'Broadcast', sub: 'Sports TV' },
  { id: 'vintage', name: 'Vintage', sub: '70s print' },
  { id: 'cool', name: 'Cool Blue', sub: 'Icy' },
  { id: 'vivid', name: 'Vivid', sub: 'Pop colour' },
  { id: 'beauty', name: 'Beauty', sub: 'Soft skin' },
];

/** 1-based index used by the shader (0 = no filter). */
export const filterIndex = (id: string) => FILTERS.findIndex((f) => f.id === id) + 1;

/**
 * `vec3 applyFilter(int f, vec3 c, vec2 uv, float clarity)` on display (sRGB)
 * colour. `clarity` = local contrast detail (pixel − its blurred
 * surroundings), for the broadcast look. `uv` = 0..1 picture position.
 */
export const FILTER_GLSL = /* glsl */ `
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 sat(vec3 c, float s) { return mix(vec3(luma(c)), c, s); }
vec3 scurve(vec3 c, float k) { return mix(c, c * c * (3.0 - 2.0 * c), k); }
float grain(vec2 uv, float t) { return fract(sin(dot(uv * 1000.0 + t, vec2(12.9898, 78.233))) * 43758.5453) - 0.5; }
// Local contrast for fine detail only: big jumps (a face against the wall)
// are left alone, so no dark or bright halo appears round people.
float detail(float clarity) { return clarity * smoothstep(0.16, 0.04, abs(clarity)); }
float vignette(vec2 uv, float k) { vec2 d = uv - 0.5; return 1.0 - k * smoothstep(0.25, 0.85, dot(d, d) * 2.2); }

vec3 applyFilter(int f, vec3 c, vec2 uv, float clarity, float t) {
  if (f == 1) { // warm film: lifted blacks, warm mids, soft highlights, grain
    c = scurve(c, 0.35);
    c = c * vec3(1.06, 1.0, 0.86) + vec3(0.035, 0.02, 0.0);
    c = mix(c, 1.0 - (1.0 - c) * (1.0 - c), 0.12);
    c = sat(c, 0.92);
    c += grain(uv, t) * 0.03;
    c *= vignette(uv, 0.25);
  } else if (f == 2) { // black & white: punchy contrast, film grain
    float l = dot(c, vec3(0.3, 0.6, 0.1));
    l = mix(l, l * l * (3.0 - 2.0 * l), 0.6);
    c = vec3(l) + grain(uv, t) * 0.035;
    c *= vignette(uv, 0.3);
  } else if (f == 3) { // sports broadcast: crisp detail, clean contrast, rich but natural colour
    c += detail(clarity) * 0.55;
    c = scurve(c, 0.35);
    float s = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
    c = sat(c, 1.0 + 0.3 * (1.0 - s));            // vibrance: muted colours gain most
    c = mix(c, c * vec3(0.97, 1.0, 1.05), 1.0 - luma(c)); // slightly cool shadows
    c = mix(c, 1.0 - (1.0 - c) * (1.0 - c), 0.06); // gentle highlight roll-off
  } else if (f == 4) { // vintage: faded, warm-yellow highlights, teal shadows
    float l = luma(c);
    c = sat(c, 0.7);
    c = mix(vec3(0.1, 0.08, 0.08), vec3(0.97, 0.92, 0.8), scurve(c, 0.2));
    c += mix(vec3(-0.01, 0.02, 0.035), vec3(0.04, 0.025, -0.03), l);
    c += grain(uv, t) * 0.035;
    c *= vignette(uv, 0.28);
  } else if (f == 5) { // cool blue
    c = scurve(c, 0.25);
    c = c * vec3(0.88, 0.98, 1.12) + vec3(0.0, 0.01, 0.03);
    c = sat(c, 0.9);
  } else if (f == 6) { // vivid: saturation where it's missing (vibrance) + contrast
    float s = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
    c = sat(c, 1.0 + 0.6 * (1.0 - s));
    c = scurve(c, 0.3);
    c += detail(clarity) * 0.2;
  } else if (f == 7) { // beauty: soft glow + a touch of warmth (skin is smoothed before)
    c = mix(c, 1.0 - (1.0 - c) * (1.0 - c), 0.1);
    c = c * vec3(1.03, 1.0, 0.98);
  }
  return clamp(c, 0.0, 1.0);
}
`;
