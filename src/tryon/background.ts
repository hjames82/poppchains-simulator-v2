// Photo-booth effects: replace the room behind people with a scene, and
// colour filters for the whole picture. Everything runs on the GPU.
//
// How people are cut out (the "matte"):
//  1. The segmentation worker (~12×/s) says how likely each pixel is a
//     person (soft, 640 px wide). New masks are blended with the previous one
//     (strongly where it changed a lot, gently where it only flickers).
//  2. Every frame, a "fast guided filter" snaps that coarse mask to the edges
//     in the CURRENT camera picture (He et al.): at low resolution it fits
//     mask ≈ a·brightness + b in small windows, then applies a and b at full
//     resolution. Hair strands and fingers follow the picture, and a mask
//     that is a frame or two old still lines up with the person.
//  3. Edges are "unmixed": the blurred room colour is subtracted from
//     see-through edge pixels, so no halo of the old room shows round hair.
//  4. Light wrap + a colour grade per scene make people sit in the scene.
// The jewelry is drawn after this, so it always stays in front.
import * as THREE from 'three';
import { SCENES, SCENE_GLSL, sceneIndex, type SceneDef } from './scenes';
import { FILTERS, FILTER_GLSL, filterIndex, type FilterDef } from './filters';
import { personMask } from './occlusion';

const QUAD = new THREE.PlaneGeometry(1, 1);
const PASS_CAM = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const PASS_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }`;
const PLANE_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const COLOR_GLSL = /* glsl */ `
vec3 toSrgb(vec3 c) { c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 toLin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
`;

/** Camera colour in linear light. Three.js hands video frames over undecoded (uCamRaw = 1). */
const CAM_GLSL = /* glsl */ `
uniform float uCamRaw;
vec3 camLin(vec2 uv) { vec3 c = texture2D(tCam, uv).rgb; return uCamRaw > 0.5 ? toLin(c) : c; }
`;

type Uniforms = Record<string, THREE.IUniform>;

/** One full-screen GPU pass. */
class Pass {
  readonly mat: THREE.ShaderMaterial;
  private scene = new THREE.Scene();
  constructor(frag: string, uniforms: Uniforms) {
    this.mat = new THREE.ShaderMaterial({ vertexShader: PASS_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false });
    const m = new THREE.Mesh(QUAD, this.mat);
    m.frustumCulled = false;
    this.scene.add(m);
  }
  get u() {
    return this.mat.uniforms;
  }
  run(r: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null) {
    r.setRenderTarget(target);
    r.render(this.scene, PASS_CAM);
  }
}

const rt = (w: number, h: number, type: THREE.TextureDataType = THREE.HalfFloatType, filter: THREE.MagnificationTextureFilter = THREE.LinearFilter) =>
  new THREE.WebGLRenderTarget(w, h, { type, minFilter: filter, magFilter: filter, depthBuffer: false, generateMipmaps: false });

// ---------------------------------------------------------------- shaders

/** Blends a new segmentation mask into the running one (R = person, G = skin). */
const MASK_FRAG = /* glsl */ `
uniform sampler2D tNew; uniform sampler2D tPrev; uniform sampler2D tDepth;
uniform float uReset; uniform float uDepthOn;
varying vec2 vUv;
void main() {
  vec2 nu = vec2(vUv.x, 1.0 - vUv.y);
  vec2 n = texture2D(tNew, nu).rg;
  if (uDepthOn > 0.5) {
    // LiDAR: well behind everyone's chest can't be a person.
    float near = texture2D(tDepth, nu).r;
    n.r *= mix(0.12, 1.0, near);
  }
  vec2 o = texture2D(tPrev, vUv).rg;
  float k = uReset > 0.5 ? 1.0 : mix(0.55, 1.0, smoothstep(0.2, 0.6, abs(n.r - o.r)));
  gl_FragColor = vec4(mix(o, n, k), 0.0, 1.0);
}`;

/**
 * Low-res guide statistics for the colour guided filter (I = camera colour, p = mask):
 * 0: (I, p)  1: (I·p)  2: (rr, rg, rb, gg)  3: (gb, bb)
 */
const PACK_FRAG = /* glsl */ `
uniform sampler2D tCam; uniform sampler2D tMask; uniform vec2 uTexel; uniform int uWhich;
varying vec2 vUv;
${COLOR_GLSL}
${CAM_GLSL}
void main() {
  vec3 c = camLin(vUv + uTexel * vec2(-0.5, -0.5)) + camLin(vUv + uTexel * vec2(0.5, -0.5))
         + camLin(vUv + uTexel * vec2(-0.5, 0.5)) + camLin(vUv + uTexel * vec2(0.5, 0.5));
  c = toSrgb(c * 0.25);
  float p = texture2D(tMask, vUv).r;
  if (uWhich == 0) gl_FragColor = vec4(c, p);
  else if (uWhich == 1) gl_FragColor = vec4(c * p, 1.0);
  else if (uWhich == 2) gl_FragColor = vec4(c.r * c.r, c.r * c.g, c.r * c.b, c.g * c.g);
  else gl_FragColor = vec4(c.g * c.b, c.b * c.b, 0.0, 1.0);
}`;

const BLUR_FRAG = /* glsl */ `
uniform sampler2D tSrc; uniform vec2 uStep; uniform int uR;
varying vec2 vUv;
void main() {
  vec4 s = vec4(0.0);
  for (int i = -12; i <= 12; i++) {
    if (i < -uR || i > uR) continue;
    s += texture2D(tSrc, vUv + float(i) * uStep);
  }
  gl_FragColor = s / float(2 * uR + 1);
}`;

/** Colour guided filter: per window, mask ≈ a·colour + b (a = Σ⁻¹·cov(I, p)). */
const COEF_FRAG = /* glsl */ `
uniform sampler2D tS0; uniform sampler2D tS1; uniform sampler2D tS2; uniform sampler2D tS3; uniform float uEps;
varying vec2 vUv;
void main() {
  vec4 s0 = texture2D(tS0, vUv);
  vec3 s1 = texture2D(tS1, vUv).rgb;
  vec4 s2 = texture2D(tS2, vUv);
  vec2 s3 = texture2D(tS3, vUv).rg;
  vec3 m = s0.rgb;
  float mp = s0.a;
  vec3 cov = s1 - m * mp;
  float rr = s2.x - m.r * m.r + uEps, rg = s2.y - m.r * m.g, rb = s2.z - m.r * m.b;
  float gg = s2.w - m.g * m.g + uEps, gb = s3.x - m.g * m.b, bb = s3.y - m.b * m.b + uEps;
  mat3 S = mat3(rr, rg, rb, rg, gg, gb, rb, gb, bb);
  vec3 a = inverse(S) * cov;
  gl_FragColor = vec4(a, mp - dot(a, m));
}`;

/**
 * Colour of the room without people (uFg = 0: for the halo fix and the
 * blurred-room scene) or of the people without the room (uFg = 1: keeps
 * edge colours true), spread by the blur that follows.
 */
const ROOM_FRAG = /* glsl */ `
uniform sampler2D tCam; uniform sampler2D tMask; uniform vec2 uTexel; uniform float uFg;
varying vec2 vUv;
${COLOR_GLSL}
${CAM_GLSL}
void main() {
  vec3 c = camLin(vUv + uTexel * vec2(-0.5, -0.5)) + camLin(vUv + uTexel * vec2(0.5, -0.5))
         + camLin(vUv + uTexel * vec2(-0.5, 0.5)) + camLin(vUv + uTexel * vec2(0.5, 0.5));
  float p0 = texture2D(tMask, vUv).r;
  float pa = texture2D(tMask, vUv + uTexel * vec2(3.0, 0.0)).r;
  float pb = texture2D(tMask, vUv - uTexel * vec2(3.0, 0.0)).r;
  float pc = texture2D(tMask, vUv + uTexel * vec2(0.0, 3.0)).r;
  float pd = texture2D(tMask, vUv - uTexel * vec2(0.0, 3.0)).r;
  float w = uFg > 0.5
    ? smoothstep(0.6, 0.95, min(p0, min(min(pa, pb), min(pc, pd))))   // surely person
    : smoothstep(0.35, 0.05, max(p0, max(max(pa, pb), max(pc, pd)))); // surely room
  gl_FragColor = vec4(c * 0.25 * w, w);
}`;

/**
 * Clean plate: what the room looks like without anyone in it, learned over
 * time wherever the room is surely visible (the kiosk camera doesn't move).
 * rgb = room colour (display), a = how much to trust it: it falls when the
 * room keeps changing (moving camera, people walking through).
 */
const PLATE_FRAG = /* glsl */ `
uniform sampler2D tCam; uniform sampler2D tMask; uniform sampler2D tPrev; uniform vec2 uTexel; uniform vec2 uMaskTexel; uniform float uReset;
varying vec2 vUv;
${COLOR_GLSL}
${CAM_GLSL}
void main() {
  vec3 c = camLin(vUv + uTexel * vec2(-0.25, -0.25)) + camLin(vUv + uTexel * vec2(0.25, -0.25))
         + camLin(vUv + uTexel * vec2(-0.25, 0.25)) + camLin(vUv + uTexel * vec2(0.25, 0.25));
  c = toSrgb(c * 0.25);
  float pm = texture2D(tMask, vUv).r;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.7854;
    pm = max(pm, texture2D(tMask, vUv + vec2(cos(a), sin(a)) * uMaskTexel * 6.0).r);
  }
  float room = smoothstep(0.2, 0.04, pm);
  vec4 o = texture2D(tPrev, vUv);
  if (uReset > 0.5) o = vec4(c, 0.0);
  float d = max(abs(c.r - o.r), max(abs(c.g - o.g), abs(c.b - o.b)));
  float agree = 1.0 - smoothstep(0.04, 0.1, d);
  // seen: follow the room (fast when it disagrees), trust grows when it agrees
  vec3 rgb = mix(o.rgb, c, room * mix(0.35, 0.06, agree * o.a));
  float a = mix(o.a, agree, room * 0.08);
  gl_FragColor = vec4(rgb, a * (1.0 - 0.0005 * (1.0 - room)));
}`;

/**
 * Portrait scene: the real room behind people as a fast lens would blur it —
 * every point spreads into a disc and bright lights bloom into round
 * highlights (bokeh). People are left out of the blur so no dark ghost of
 * them smears into the background. rgb = linear colour, a = how much room was seen.
 */
const BOKEH_FRAG = /* glsl */ `
uniform sampler2D tCam; uniform sampler2D tMask; uniform vec2 uRadius;
varying vec2 vUv;
${COLOR_GLSL}
${CAM_GLSL}
void main() {
  vec3 acc = vec3(0.0);
  float ws = 0.0, seen = 0.0;
  for (int i = 0; i < 48; i++) {
    float fi = float(i) + 0.5;
    float r = sqrt(fi / 48.0);
    float a = fi * 2.39996;
    vec2 uv = vUv + vec2(cos(a), sin(a)) * r * uRadius;
    vec3 c = camLin(uv);
    float m = texture2D(tMask, uv).r;
    float w = 1.0 - smoothstep(0.06, 0.3, m);
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float boost = 1.0 + 7.0 * smoothstep(0.45, 0.95, l); // lights bloom into discs
    acc += c * boost * w;
    ws += w * (1.0 + 0.35 * (boost - 1.0));
    seen += w;
  }
  gl_FragColor = vec4(acc / max(ws, 1e-3), seen / 48.0);
}`;

const SCENE_FRAG = /* glsl */ `
uniform int uScene; uniform float uTime; uniform float uA;
varying vec2 vUv;
${COLOR_GLSL}
${SCENE_GLSL}
void main() {
  vec3 c = drawScene(uScene, vUv, uA, uTime);
  // soft highlight shoulder instead of clipping bright lights
  c = mix(c, 0.8 + 0.2 * (1.0 - exp(-(c - 0.8) / 0.2)), step(0.8, c));
  gl_FragColor = vec4(toSrgb(c), 1.0);
}`;

/** Small blurred copy of the scene (light wrap): input sRGB (scene) or linear room. */
const SMALL_FRAG = /* glsl */ `
uniform sampler2D tSrc; uniform float uRoom; uniform vec2 uTexel; uniform float uMirror;
varying vec2 vUv;
${COLOR_GLSL}
vec3 get(vec2 uv) {
  if (uRoom > 0.5) {
    vec2 cu = uMirror > 0.5 ? vec2(1.0 - uv.x, uv.y) : uv;
    vec4 r = texture2D(tSrc, cu);
    return toSrgb(r.rgb / max(r.a, 1e-3));
  }
  return texture2D(tSrc, uv).rgb;
}
void main() {
  vec3 s = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) s += get(vUv + vec2(float(x), float(y)) * uTexel);
  gl_FragColor = vec4(s / 9.0, 1.0);
}`;

/** Draws the picture: camera, matte, scene, light wrap, colour filter. */
const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tCam; uniform sampler2D tMask; uniform sampler2D tAB; uniform sampler2D tAux; uniform sampler2D tRoom;
uniform sampler2D tFg; uniform sampler2D tScene; uniform sampler2D tSceneBlur; uniform sampler2D tPlate; uniform float uPlate; uniform sampler2D tBokeh;
uniform float uMirror; uniform float uSceneOn; uniform float uRoomScene; uniform float uPipe;
uniform float uWrap; uniform vec3 uMatch; uniform sampler2D tSceneAmb; uniform float uRelight; uniform int uFilter; uniform vec2 uCamTexel; uniform float uTime;
uniform vec2 uInvRes; uniform int uDebug; uniform float uAlphaLo; uniform float uAlphaHi;
varying vec2 vUv;
${COLOR_GLSL}
${CAM_GLSL}
${FILTER_GLSL}
void main() {
  vec2 d = vUv;
  vec2 cu = uMirror > 0.5 ? vec2(1.0 - d.x, d.y) : d;
  vec3 camL = camLin(cu);
  vec3 camS = toSrgb(camL);
  if (uFilter == 7 && uPipe > 0.5) {
    // Beauty: edge-preserving smoothing on skin only (eyes, lips and hair stay sharp).
    float skin = texture2D(tMask, cu).g;
    if (skin > 0.02) {
      vec3 acc = camS;
      float wsum = 1.0;
      for (int i = 0; i < 12; i++) {
        float a = float(i) * 0.5236 + 0.26;
        for (int ring = 1; ring <= 2; ring++) {
          vec2 o = vec2(cos(a), sin(a)) * uCamTexel * (2.5 * float(ring));
          vec3 s = toSrgb(camLin(cu + o));
          vec3 e = s - camS;
          float w = exp(-dot(e, e) * 220.0);
          acc += s * w;
          wsum += w;
        }
      }
      camS = mix(camS, acc / wsum, smoothstep(0.02, 0.6, skin) * 0.8);
      camL = toLin(camS);
    }
  }
  float I = dot(camS, vec3(0.299, 0.587, 0.114));
  vec4 aux = uPipe > 0.5 ? texture2D(tAux, cu) : vec4(camS, 1.0);
  float clarity = I - dot(aux.rgb, vec3(0.299, 0.587, 0.114));
  vec3 col = camS;
  if (uSceneOn > 0.5) {
    vec4 ab = texture2D(tAB, cu);
    float q = clamp(dot(ab.rgb, camS) + ab.a, 0.0, 1.0);
    float alpha = smoothstep(uAlphaLo, uAlphaHi, q);
    vec4 rm = texture2D(tRoom, cu);
    vec3 room = rm.rgb / max(rm.a, 1e-3);
    // Soft edge pixels that look exactly like the learned empty room are room:
    // the "ghost" round light hair on a light wall, hair that has just swung
    // away. Inside people: untouched.
    if (uPlate > 0.5) {
      vec4 pl = texture2D(tPlate, cu);
      float trust = smoothstep(0.4, 0.85, pl.a);
      float band = smoothstep(0.02, 0.2, aux.a) * (1.0 - smoothstep(0.75, 0.97, q)) * trust;
      vec3 dc = abs(camS - pl.rgb);
      float same = 1.0 - smoothstep(0.03, 0.08, max(dc.r, max(dc.g, dc.b)));
      alpha *= 1.0 - same * band;
    }
    // Unmix see-through edges: remove the room's colour so no halo shows.
    vec3 F = camL;
    if (alpha < 0.999) {
      vec3 un = clamp((camL - (1.0 - alpha) * room) / max(alpha, 0.2), 0.0, 1.0);
      un = clamp(un, camL * 0.55, camL * 1.6 + 0.04); // never swing to a different colour
      F = mix(camL, un, smoothstep(0.02, 0.15, rm.a) * 0.9);
      // ...and keep edge colours near the person's own colours (no fringes).
      vec4 fg = texture2D(tFg, cu);
      if (fg.a > 0.01) {
        vec3 fc = fg.rgb / fg.a;
        vec3 tol = vec3(mix(0.04, 1.0, smoothstep(0.55, 0.98, alpha))) + fc * 0.35;
        F = mix(F, clamp(F, fc - tol, fc + tol), smoothstep(0.01, 0.08, fg.a));
      }
    }
    // Scene light spilling round the edges, and a grade to match the scene.
    vec2 sd = uRoomScene > 0.5 ? d : gl_FragCoord.xy * uInvRes; // drawn scenes: screen space
    vec3 sb = toLin(texture2D(tSceneBlur, sd).rgb);
    float edgeWrap = uWrap * clamp((1.0 - aux.a) * 1.6, 0.0, 1.0);
    F = 1.0 - (1.0 - F) * (1.0 - sb * edgeWrap);
    F *= uMatch;
    // Lit by the scene: the light around each person (a very blurred scene)
    // tints them and sets how bright they look — warm by the sunset, pink
    // and blue in the neon street — so they look photographed there.
    vec3 amb = toLin(texture2D(tSceneAmb, sd).rgb);
    float al = dot(amb, vec3(0.2126, 0.7152, 0.0722));
    vec3 tint = amb / max(al, 1e-3);
    tint = clamp(tint / max(max(tint.r, max(tint.g, tint.b)), 1e-3) * 1.15, 0.0, 1.15);
    float lev = clamp(sqrt(al / 0.12), 0.62, 1.08);
    F *= mix(vec3(1.0), tint * lev, uRelight);
    vec3 S = toLin(texture2D(tScene, sd).rgb);
    if (uRoomScene > 0.5) {
      vec4 bk = texture2D(tBokeh, cu);
      S = mix(room, bk.rgb, smoothstep(0.03, 0.25, bk.a));
      if (rm.a < 0.02 && bk.a < 0.03) S = camL; // no room seen yet here
      S *= 0.94;
    }
    if (uDebug == 1) S = vec3(0.0, 1.0, 0.0);
    col = toSrgb(mix(S, F, alpha));
    if (uDebug == 2) col = toSrgb(S);
    if (uDebug == 3) col = vec3(alpha);
    if (uDebug == 4) col = texture2D(tPlate, cu).rgb * mix(0.3, 1.0, texture2D(tPlate, cu).a);
    clarity *= alpha;
  }
  col = applyFilter(uFilter, col, d, clarity, uTime);
  gl_FragColor = vec4(col, 1.0);
}`;

// ---------------------------------------------------------------- the effects

export interface EffectCard {
  selected: boolean;
  img?: string;
  name: string;
  sub?: string;
  cls?: string;
  onClick: () => void;
}

type DepthFrame = { depth: { w: number; h: number; data: Uint8Array; metresPerStep: number } | null; people: { chestZ?: number | null }[] };

export class Effects {
  scene: SceneDef | null = null;
  filter: FilterDef | null = null;
  /** Shown on the camera plane while an effect is on. */
  readonly material: THREE.ShaderMaterial;
  /** Called when the scene or filter changes (to refresh the cards). */
  onChange: (() => void) | null = null;

  private cam: THREE.Texture | null = null;
  private srcW = 16;
  private srcH = 9;
  private maskTex: THREE.DataTexture | null = null;
  private maskVersion = -1;
  private maskA: THREE.WebGLRenderTarget | null = null;
  private maskB: THREE.WebGLRenderTarget | null = null;
  private maskReset = true;
  private depthTex: THREE.DataTexture | null = null;
  private depthAt = -1e9;
  private low: { pk: THREE.WebGLRenderTarget[]; st: THREE.WebGLRenderTarget[]; tmp: THREE.WebGLRenderTarget; coef: THREE.WebGLRenderTarget; tmpH: THREE.WebGLRenderTarget; ab: THREE.WebGLRenderTarget; aux: THREE.WebGLRenderTarget } | null = null;
  private roomRT: Record<'pack' | 'tmp' | 'out', THREE.WebGLRenderTarget> | null = null;
  private fgRT: Record<'pack' | 'tmp' | 'out', THREE.WebGLRenderTarget> | null = null;
  private sceneRT: THREE.WebGLRenderTarget | null = null;
  private plate: { a: THREE.WebGLRenderTarget; b: THREE.WebGLRenderTarget } | null = null;
  private plateReset = true;
  private usePlate = true;
  private screen = new THREE.Vector2(1, 1);
  private small = { a: rt(160, 90, THREE.UnsignedByteType), b: rt(160, 90, THREE.UnsignedByteType), c: rt(160, 90, THREE.UnsignedByteType) };
  private sceneDrawn = '';
  private sceneFrame = 0;
  private logo: THREE.CanvasTexture;
  private thumbs = new Map<string, string>();
  private filterThumbsAt = -1e9;
  private t0 = performance.now();
  private radius = 4;

  private pMask: Pass;
  private pPack: Pass;
  private pBlur: Pass;
  private pCoef: Pass;
  private pRoom: Pass;
  private pScene: Pass;
  private pSmall: Pass;
  private pThumb: Pass;
  private pPlate: Pass;
  private pBokeh: Pass;
  private bokehRT: THREE.WebGLRenderTarget | null = null;
  private bokehTmp: THREE.WebGLRenderTarget | null = null;

  constructor(private renderer: THREE.WebGLRenderer) {
    this.logo = logoTexture();
    const q = new URLSearchParams(location.search);
    // ?matteEps= / ?matteR= tune the edge snapping (smaller eps = follows the picture more).
    const eps = Number(q.get('matteEps') ?? 0.0005);
    this.radius = Number(q.get('matteR') ?? 4);
    this.pMask = new Pass(MASK_FRAG, { tNew: { value: null }, tPrev: { value: null }, tDepth: { value: null }, uReset: { value: 1 }, uDepthOn: { value: 0 } });
    this.pPack = new Pass(PACK_FRAG, { uCamRaw: { value: 0 }, tCam: { value: null }, tMask: { value: null }, uTexel: { value: new THREE.Vector2() }, uWhich: { value: 0 } });
    this.pBlur = new Pass(BLUR_FRAG, { tSrc: { value: null }, uStep: { value: new THREE.Vector2() }, uR: { value: 4 } });
    this.pCoef = new Pass(COEF_FRAG, { tS0: { value: null }, tS1: { value: null }, tS2: { value: null }, tS3: { value: null }, uEps: { value: eps } });
    this.pRoom = new Pass(ROOM_FRAG, { uCamRaw: { value: 0 }, tCam: { value: null }, tMask: { value: null }, uTexel: { value: new THREE.Vector2() }, uFg: { value: 0 } });
    this.pPlate = new Pass(PLATE_FRAG, { uCamRaw: { value: 0 }, tCam: { value: null }, tMask: { value: null }, tPrev: { value: null }, uTexel: { value: new THREE.Vector2() }, uMaskTexel: { value: new THREE.Vector2() }, uReset: { value: 1 } });
    this.pBokeh = new Pass(BOKEH_FRAG, { uCamRaw: { value: 0 }, tCam: { value: null }, tMask: { value: null }, uRadius: { value: new THREE.Vector2() } });
    // ?plate=0 turns off the learned empty-room picture (edge clean-up).
    this.usePlate = q.get('plate') !== '0';
    this.pScene = new Pass(SCENE_FRAG, { uScene: { value: 0 }, uTime: { value: 0 }, uA: { value: 16 / 9 }, uLogo: { value: this.logo }, uLogoAspect: { value: 4 } });
    this.pSmall = new Pass(SMALL_FRAG, { tSrc: { value: null }, uRoom: { value: 0 }, uTexel: { value: new THREE.Vector2(1 / 160, 1 / 90) }, uMirror: { value: 0 } });
    const cu: Uniforms = {
      uCamRaw: { value: 0 },
      tCam: { value: null },
      tMask: { value: null },
      tAB: { value: null },
      tAux: { value: null },
      tRoom: { value: null },
      tFg: { value: null },
      tScene: { value: null },
      tSceneBlur: { value: this.small.a.texture },
      tSceneAmb: { value: this.small.c.texture },
      uRelight: { value: 0 },
      tPlate: { value: null },
      tBokeh: { value: null },
      uPlate: { value: 0 },
      uMirror: { value: 0 },
      uSceneOn: { value: 0 },
      uRoomScene: { value: 0 },
      uPipe: { value: 0 },
      uWrap: { value: 0.5 },
      uMatch: { value: new THREE.Vector3(1, 1, 1) },
      uFilter: { value: 0 },
      uCamTexel: { value: new THREE.Vector2(1 / 1920, 1 / 1080) },
      uTime: { value: 0 },
      uInvRes: { value: new THREE.Vector2(1, 1) },
      uAlphaLo: { value: Number(q.get('matteLo') ?? 0.25) },
      uAlphaHi: { value: Number(q.get('matteHi') ?? 0.8) },
      // ?debug=matte (green screen) | scene (scene only) | alpha (the cut-out as black & white) | plate (learned empty room)
      uDebug: { value: ['', 'matte', 'scene', 'alpha', 'plate'].indexOf(new URLSearchParams(location.search).get('debug') ?? '') },
    };
    this.material = new THREE.ShaderMaterial({ vertexShader: PLANE_VERT, fragmentShader: COMPOSITE_FRAG, uniforms: cu, depthTest: false, depthWrite: false });
    this.pThumb = new Pass(COMPOSITE_FRAG, cu);

    this.setScene(q.get('scene'));
    this.setFilter(q.get('filter'));
  }

  /** True when the camera picture needs this effects pass. */
  get active() {
    return !!(this.scene || this.filter);
  }

  setScene(id: string | null) {
    if (!this.scene) this.plateReset = true;
    this.scene = SCENES.find((s) => s.id === id) ?? null;
    this.sceneDrawn = '';
    this.onChange?.();
  }

  setFilter(id: string | null) {
    this.filter = FILTERS.find((f) => f.id === id) ?? null;
    this.onChange?.();
  }

  /** Next/previous scene (swipe on the Scenes tab). Returns its name. */
  cycleScene(step: number) {
    const ids = [null, ...SCENES.map((s) => s.id)];
    const i = ids.indexOf(this.scene?.id ?? null);
    this.setScene(ids[(i + step + ids.length) % ids.length]);
    return this.scene?.name ?? 'No scene';
  }

  clear() {
    this.scene = null;
    this.filter = null;
    this.onChange?.();
  }

  setCamera(tex: THREE.Texture | null, w: number, h: number) {
    this.cam = tex;
    this.setSize(w, h);
  }

  setSize(w: number, h: number) {
    if (w === this.srcW && h === this.srcH && this.low) return;
    this.srcW = w;
    this.srcH = h;
    if (this.low) for (const r of [...this.low.pk, ...this.low.st, this.low.tmp, this.low.coef, this.low.tmpH, this.low.ab, this.low.aux]) r.dispose();
    for (const set of [this.roomRT, this.fgRT]) if (set) for (const r of Object.values(set)) r.dispose();
    this.sceneRT?.dispose();
    this.plate?.a.dispose();
    this.plate?.b.dispose();
    const aspect = w / h;
    // Guided filter at ~480 px across; the room at half that.
    const lw = aspect >= 1 ? 480 : Math.round(480 * aspect);
    const lh = aspect >= 1 ? Math.round(480 / aspect) : 480;
    // Statistics need full float precision (variances are small differences).
    const ft = this.renderer.extensions.has('EXT_color_buffer_float') ? THREE.FloatType : THREE.HalfFloatType;
    const nearest = (type: THREE.TextureDataType) => rt(lw, lh, type, THREE.NearestFilter);
    this.low = {
      pk: [0, 1, 2, 3].map(() => nearest(ft)),
      st: [0, 1, 2, 3].map(() => nearest(ft)),
      tmp: nearest(ft),
      coef: nearest(THREE.HalfFloatType),
      tmpH: nearest(THREE.HalfFloatType),
      ab: rt(lw, lh),
      aux: rt(lw, lh),
    };
    const rw = Math.round(lw / 2);
    const rh = Math.round(lh / 2);
    this.roomRT = { pack: rt(rw, rh), tmp: rt(rw, rh), out: rt(rw, rh) };
    this.fgRT = { pack: rt(rw, rh), tmp: rt(rw, rh), out: rt(rw, rh) };
    this.plate = { a: rt(lw, lh), b: rt(lw, lh) };
    this.bokehRT?.dispose();
    this.bokehTmp?.dispose();
    this.bokehRT = rt(lw, lh);
    this.bokehTmp = rt(lw, lh);
    this.plateReset = true;
    this.sceneRT = null; // sized to the screen in prepare()
    this.sceneDrawn = '';
    this.maskReset = true;
  }

  /** iPhone mode: things well behind everyone (LiDAR) are never people. */
  setDepth(f: DepthFrame | null) {
    const d = f?.depth;
    const zs = (f?.people ?? []).map((p) => p.chestZ ?? 0).filter((z) => z > 0.2);
    if (!d || !zs.length) return;
    const limit = (Math.max(...zs) + 0.7) / d.metresPerStep;
    if (!this.depthTex || this.depthTex.image.width !== d.w || this.depthTex.image.height !== d.h) {
      this.depthTex?.dispose();
      this.depthTex = new THREE.DataTexture(new Uint8Array(d.w * d.h), d.w, d.h, THREE.RedFormat, THREE.UnsignedByteType);
      this.depthTex.minFilter = this.depthTex.magFilter = THREE.LinearFilter;
      this.depthTex.unpackAlignment = 1;
    }
    const out = this.depthTex.image.data as Uint8Array;
    for (let i = 0; i < out.length; i++) {
      const v = d.data[i];
      out[i] = v === 0 || v <= limit ? 255 : 0;
    }
    this.depthTex.needsUpdate = true;
    this.depthAt = performance.now();
  }

  /** Runs the GPU passes for this frame; then draw the camera plane with `material`. */
  prepare(mirror: boolean) {
    const r = this.renderer;
    const cam = this.cam;
    if (!cam || !this.low || !this.roomRT || !this.fgRT) return;
    // Scenes are drawn for the screen's shape (a portrait phone picture shown
    // on a landscape TV must not stretch the scene).
    r.getDrawingBufferSize(this.screen);
    const sa = this.screen.x / Math.max(1, this.screen.y);
    const sw = sa >= 1 ? 1280 : Math.round(1280 * sa);
    const sh = sa >= 1 ? Math.round(1280 / sa) : 1280;
    if (!this.sceneRT || this.sceneRT.width !== sw || this.sceneRT.height !== sh) {
      this.sceneRT?.dispose();
      this.sceneRT = rt(sw, sh, THREE.UnsignedByteType);
      this.sceneDrawn = '';
    }
    const prevTarget = r.getRenderTarget();
    const raw = (cam as THREE.VideoTexture).isVideoTexture ? 1 : 0;
    this.pPack.u.uCamRaw.value = this.pRoom.u.uCamRaw.value = this.pPlate.u.uCamRaw.value = this.pBokeh.u.uCamRaw.value = this.material.uniforms.uCamRaw.value = raw;
    const t = (performance.now() - this.t0) / 1000;
    const u = this.material.uniforms;
    const L = this.low;
    const lw = L.tmp.width;
    const lh = L.tmp.height;

    // 1. latest segmentation → running mask
    const haveMask = this.updateMask();
    const mask = this.maskA;
    u.uPipe.value = haveMask && mask ? 1 : 0;
    if (haveMask && mask) {
      // 2. guided filter at low resolution
      const P = this.pPack;
      P.u.tCam.value = cam;
      P.u.tMask.value = mask.texture;
      P.u.uTexel.value.set(0.5 / lw, 0.5 / lh);
      const R0 = this.radius;
      for (let k = 0; k < 4; k++) {
        P.u.uWhich.value = k;
        P.run(r, L.pk[k]);
        this.blur(L.pk[k], L.tmp, L.st[k], R0, lw, lh);
      }
      const C = this.pCoef;
      [C.u.tS0.value, C.u.tS1.value, C.u.tS2.value, C.u.tS3.value] = L.st.map((x) => x.texture);
      C.run(r, L.coef);
      this.blur(L.coef, L.tmpH, L.ab, R0, lw, lh);
      // mean colour + mean mask over a wider window (light wrap, clarity)
      this.blur(L.st[0], L.tmp, L.aux, R0 * 2, lw, lh);
      // 3. the room without people, and the people without the room
      if (this.scene && this.plate && this.usePlate) {
        const pp = this.pPlate;
        pp.u.tCam.value = cam;
        pp.u.tMask.value = mask.texture;
        pp.u.tPrev.value = this.plate.a.texture;
        pp.u.uTexel.value.set(1 / lw, 1 / lh);
        pp.u.uMaskTexel.value.set(1 / mask.width, 1 / mask.height);
        pp.u.uReset.value = this.plateReset ? 1 : 0;
        pp.run(r, this.plate.b);
        [this.plate.a, this.plate.b] = [this.plate.b, this.plate.a];
        this.plateReset = false;
      }
      if (this.scene) {
        for (const [set, fg] of [
          [this.roomRT, 0],
          [this.fgRT, 1],
        ] as const) {
          const rw = set.pack.width;
          const rh = set.pack.height;
          this.pRoom.u.tCam.value = cam;
          this.pRoom.u.tMask.value = mask.texture;
          this.pRoom.u.uTexel.value.set(1 / rw, 1 / rh);
          this.pRoom.u.uFg.value = fg;
          this.pRoom.run(r, set.pack);
          this.blur(set.pack, set.tmp, set.out, 6, rw, rh);
          this.blur(set.out, set.tmp, set.out, 6, rw, rh);
        }
      }
    }

    // 4. the scene
    const sc = this.scene;
    if (sc && !sc.room) {
      const key = sc.id + this.sceneRT.width;
      // Moving scenes are redrawn 30×/s: smooth enough for a background, and
      // it leaves the graphics chip time for the body tracking.
      this.sceneFrame++;
      if ((sc.animated && this.sceneFrame % 2 === 0) || this.sceneDrawn !== key) {
        this.pScene.u.uScene.value = sceneIndex(sc.id);
        this.pScene.u.uTime.value = t;
        this.pScene.u.uA.value = sw / sh;
        this.pScene.run(r, this.sceneRT);
        this.pSmall.u.tSrc.value = this.sceneRT.texture;
        this.pSmall.u.uRoom.value = 0;
        this.pSmall.run(r, this.small.a);
        this.blur(this.small.a, this.small.b, this.small.a, 3, 160, 90);
        this.blur(this.small.a, this.small.b, this.small.c, 12, 160, 90);
        this.blur(this.small.c, this.small.b, this.small.c, 12, 160, 90);
        this.sceneDrawn = key;
      }
    } else if (sc?.room && haveMask && mask && this.bokehRT) {
      const b = this.pBokeh;
      b.u.tCam.value = cam;
      b.u.tMask.value = mask.texture;
      const rad = 0.028; // of the picture height
      b.u.uRadius.value.set((rad * this.srcH) / this.srcW, rad);
      b.run(r, this.bokehRT);
      if (this.bokehTmp) this.blur(this.bokehRT, this.bokehTmp, this.bokehRT, 1, lw, lh); // smooths the sampling
      this.pSmall.u.tSrc.value = this.roomRT.out.texture;
      this.pSmall.u.uRoom.value = 1;
      this.pSmall.u.uMirror.value = mirror ? 1 : 0;
      this.pSmall.run(r, this.small.a);
      this.blur(this.small.a, this.small.b, this.small.a, 3, 160, 90);
      this.blur(this.small.a, this.small.b, this.small.c, 12, 160, 90);
      this.blur(this.small.c, this.small.b, this.small.c, 12, 160, 90);
    }
    r.setRenderTarget(prevTarget);

    u.tCam.value = cam;
    u.tMask.value = mask?.texture ?? null;
    u.tAB.value = L.ab.texture;
    u.tAux.value = L.aux.texture;
    u.tRoom.value = this.roomRT.out.texture;
    u.tFg.value = this.fgRT.out.texture;
    u.tPlate.value = this.plate?.a.texture ?? null;
    u.tBokeh.value = this.bokehRT?.texture ?? null;
    u.uPlate.value = this.usePlate && this.plate ? 1 : 0;
    u.tScene.value = this.sceneRT.texture;
    u.tSceneBlur.value = this.small.a.texture;
    u.uMirror.value = mirror ? 1 : 0;
    u.uSceneOn.value = sc && haveMask ? 1 : 0;
    u.uRoomScene.value = sc?.room ? 1 : 0;
    u.uWrap.value = sc?.wrap ?? 0;
    u.uMatch.value.set(...(sc?.match ?? [1, 1, 1]));
    u.uRelight.value = sc?.relight ?? 0;
    u.tSceneAmb.value = this.small.c.texture;
    u.uFilter.value = this.filter ? filterIndex(this.filter.id) : 0;
    u.uCamTexel.value.set(1 / this.srcW, 1 / this.srcH);
    u.uTime.value = t;
    u.uInvRes.value.set(1 / this.screen.x, 1 / this.screen.y);
  }

  /** Separable box blur src → tmp → out (out may be src). */
  private blur(src: THREE.WebGLRenderTarget, tmp: THREE.WebGLRenderTarget, out: THREE.WebGLRenderTarget, radius: number, w: number, h: number) {
    const r = this.renderer;
    const b = this.pBlur;
    b.u.uR.value = radius;
    b.u.tSrc.value = src.texture;
    b.u.uStep.value.set(1 / w, 0);
    b.run(r, tmp);
    b.u.tSrc.value = tmp.texture;
    b.u.uStep.value.set(0, 1 / h);
    b.run(r, out);
  }

  /** Uploads a new mask from the segmentation and blends it in. False until one exists. */
  private updateMask() {
    const m = personMask;
    if (!m.data || !m.w) return false;
    if (m.version === this.maskVersion && this.maskA) return true;
    this.maskVersion = m.version;
    if (!this.maskTex || this.maskTex.image.width !== m.w || this.maskTex.image.height !== m.h) {
      this.maskTex?.dispose();
      this.maskTex = new THREE.DataTexture(new Uint8Array(m.w * m.h * 2), m.w, m.h, THREE.RGFormat, THREE.UnsignedByteType);
      this.maskTex.minFilter = this.maskTex.magFilter = THREE.LinearFilter;
      this.maskTex.unpackAlignment = 1;
      this.maskA?.dispose();
      this.maskB?.dispose();
      this.maskA = rt(m.w, m.h, THREE.UnsignedByteType);
      this.maskB = rt(m.w, m.h, THREE.UnsignedByteType);
      this.maskReset = true;
    }
    (this.maskTex.image.data as Uint8Array).set(m.data);
    this.maskTex.needsUpdate = true;
    const p = this.pMask;
    p.u.tNew.value = this.maskTex;
    p.u.tPrev.value = this.maskA!.texture;
    p.u.uReset.value = this.maskReset ? 1 : 0;
    const depthOn = this.depthTex && performance.now() - this.depthAt < 600;
    p.u.uDepthOn.value = depthOn ? 1 : 0;
    p.u.tDepth.value = this.depthTex;
    p.run(this.renderer, this.maskB);
    [this.maskA, this.maskB] = [this.maskB, this.maskA];
    this.maskReset = false;
    return true;
  }

  // ---------------------------------------------------------------- cards

  /** Cards for the Scenes tab: backgrounds, then colour filters. */
  cards(): EffectCard[] {
    this.makeThumbs();
    const out: EffectCard[] = [];
    out.push({ selected: !this.scene, img: this.plainThumb('scene'), name: 'No scene', sub: 'Real room', cls: 'scene', onClick: () => this.setScene(null) });
    for (const s of SCENES) out.push({ selected: this.scene?.id === s.id, img: this.thumbs.get(`s:${s.id}`), name: s.name, sub: s.sub, cls: 'scene', onClick: () => this.setScene(this.scene?.id === s.id ? null : s.id) });
    out.push({ selected: !this.filter, img: this.thumbs.get('f:none') ?? this.plainThumb('filter'), name: 'No filter', sub: 'True colour', cls: 'filter filter-start', onClick: () => this.setFilter(null) });
    for (const f of FILTERS) out.push({ selected: this.filter?.id === f.id, img: this.thumbs.get(`f:${f.id}`) ?? this.plainThumb('filter'), name: f.name, sub: f.sub, cls: 'filter', onClick: () => this.setFilter(this.filter?.id === f.id ? null : f.id) });
    return out;
  }

  /** Simple picture for "No scene" / a filter before the camera is on. */
  private plainThumb(kind: 'scene' | 'filter') {
    const key = `plain:${kind}`;
    let url = this.thumbs.get(key);
    if (!url) {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 144;
      const ctx = c.getContext('2d')!;
      const g = ctx.createLinearGradient(0, 0, 256, 144);
      g.addColorStop(0, kind === 'scene' ? '#5d5852' : '#7d5a8c');
      g.addColorStop(1, kind === 'scene' ? '#2f2c29' : '#2c4f6b');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 256, 144);
      drawSilhouette(ctx, 256, 144, 'rgba(25,22,24,0.95)');
      url = c.toDataURL('image/jpeg', 0.85);
      this.thumbs.set(key, url);
    }
    return url;
  }

  /** Scene pictures once; filter pictures from the live camera (at most every 3 s). */
  private makeThumbs() {
    const r = this.renderer;
    const w = 256;
    const h = 144;
    const target = rt(w, h, THREE.UnsignedByteType);
    const prev = r.getRenderTarget();
    try {
      for (const s of SCENES) {
        if (this.thumbs.has(`s:${s.id}`)) continue;
        if (s.room) {
          this.thumbs.set(`s:${s.id}`, roomThumb(w, h));
          continue;
        }
        this.pScene.u.uScene.value = sceneIndex(s.id);
        this.pScene.u.uTime.value = 3.2;
        this.pScene.u.uA.value = w / h;
        this.pScene.run(r, target);
        this.thumbs.set(`s:${s.id}`, readThumb(r, target, w, h, true));
      }
      const now = performance.now();
      if (this.cam && now - this.filterThumbsAt > 3000) {
        this.filterThumbsAt = now;
        const u = this.material.uniforms;
        const saved = { scene: u.uSceneOn.value, filter: u.uFilter.value, mirror: u.uMirror.value, tex: u.tCam.value };
        u.tCam.value = this.cam;
        u.uSceneOn.value = 0;
        u.uMirror.value = 1;
        for (const f of [{ id: 'none' }, ...FILTERS]) {
          u.uFilter.value = f.id === 'none' ? 0 : filterIndex(f.id);
          this.pThumb.run(r, target);
          this.thumbs.set(`f:${f.id}`, readThumb(r, target, w, h, false));
        }
        u.uSceneOn.value = saved.scene;
        u.uFilter.value = saved.filter;
        u.uMirror.value = saved.mirror;
        u.tCam.value = saved.tex;
      }
    } catch (err) {
      console.warn('Scene thumbnails failed', err);
    } finally {
      r.setRenderTarget(prev);
      target.dispose();
    }
  }
}

/** Reads a small render target into a JPEG data URL (with a person outline for scenes). */
function readThumb(r: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, w: number, h: number, silhouette: boolean) {
  const px = new Uint8Array(w * h * 4);
  r.readRenderTargetPixels(target, 0, 0, w, h, px);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
  ctx.putImageData(img, 0, 0);
  if (silhouette) drawSilhouette(ctx, w, h, 'rgba(20,18,22,0.92)');
  return c.toDataURL('image/jpeg', 0.85);
}

function drawSilhouette(ctx: CanvasRenderingContext2D, w: number, h: number, fill: string) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.ellipse(w / 2, h * 0.42, h * 0.13, h * 0.16, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(w / 2 - h * 0.42, h);
  ctx.bezierCurveTo(w / 2 - h * 0.4, h * 0.7, w / 2 - h * 0.2, h * 0.62, w / 2, h * 0.62);
  ctx.bezierCurveTo(w / 2 + h * 0.2, h * 0.62, w / 2 + h * 0.4, h * 0.7, w / 2 + h * 0.42, h);
  ctx.closePath();
  ctx.fill();
  // a gold chain, of course
  ctx.strokeStyle = '#e8b64c';
  ctx.lineWidth = Math.max(1.5, h * 0.018);
  ctx.beginPath();
  ctx.moveTo(w / 2 - h * 0.09, h * 0.64);
  ctx.quadraticCurveTo(w / 2, h * 0.86, w / 2 + h * 0.09, h * 0.64);
  ctx.stroke();
}

/** Thumbnail for "Portrait" (blurred room): soft room-like blobs. */
function roomThumb(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#6f6a63');
  g.addColorStop(1, '#3d3a37');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.filter = 'blur(10px)';
  const blobs: [number, number, number, string][] = [
    [0.15, 0.3, 0.2, '#c9b99a'],
    [0.85, 0.25, 0.18, '#9fb3c4'],
    [0.75, 0.8, 0.25, '#5b4a3c'],
    [0.2, 0.85, 0.22, '#8a7b66'],
  ];
  for (const [x, y, r, col] of blobs) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(x * w, y * h, r * h, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.filter = 'none';
  drawSilhouette(ctx, w, h, 'rgba(25,22,24,0.95)');
  return c.toDataURL('image/jpeg', 0.85);
}

/** "POPP CHAINS" wordmark (white on black, red channel used as a mask). */
function logoTexture() {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 150px "Helvetica Neue", Helvetica, Arial, sans-serif';
  const text = 'POPP CHAINS';
  // letter-spaced by hand
  const spacing = 14;
  const widths = [...text].map((ch) => ctx.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0) + spacing * (text.length - 1);
  const scale = Math.min(1, (c.width * 0.94) / total);
  ctx.save();
  ctx.translate(c.width / 2, c.height / 2);
  ctx.scale(scale, scale);
  let x = -total / 2;
  ctx.textAlign = 'left';
  for (let i = 0; i < text.length; i++) {
    ctx.fillText(text[i], x, 0);
    x += widths[i] + spacing;
  }
  ctx.restore();
  const tex = new THREE.CanvasTexture(c);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  return tex;
}
