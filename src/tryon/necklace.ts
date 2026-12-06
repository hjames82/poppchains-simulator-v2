import * as THREE from 'three';
import { config, fit, FIT_DEFAULTS } from './config';
import { loadLinkGeometry, loadPendant, type ChainItem, type PendantItem } from './catalog';
import type { SurfaceFn } from './drape';
import { metalMaterial, plasticMaterial, shadowMaterial, stoneMaterial } from './materials';
import { LM, type Landmark } from './tracking';
import { predictChain, type FitModelFile } from './fitmodel';

/**
 * The trained chain-fit model (public/fit-model.json, learned from the owner's
 * photos of people wearing Popp chains). When loaded, it decides where the
 * chain meets the neck and how low it hangs; the hand-tuned rules below are
 * the fallback. ?fitModel=0 turns it off (to compare).
 */
let fitModel: FitModelFile | null = null;
/** The fixed studio reflections (set by the stage); pendants always use these. */
let studioEnvironment: THREE.Texture | null = null;
export function setStudioEnvironment(t: THREE.Texture) {
  studioEnvironment = t;
}
export async function loadFitModel() {
  // ?fitModel=0 turns the model off (old rules); ?fitModel=/path.json loads
  // another model file (self-test A/B comparisons).
  const choice = new URLSearchParams(location.search).get('fitModel');
  if (choice === '0') return;
  try {
    const res = await fetch(choice && choice.startsWith('/') ? choice : '/fit-model.json', { cache: 'no-store' });
    if (res.ok) fitModel = await res.json();
  } catch {
    /* no model: rules */
  }
}
export const fitModelInfo = () => (fitModel ? { people: fitModel.people, trainedAt: fitModel.trainedAt, heldOut: fitModel.heldOut } : null);

type V2 = THREE.Vector2;
const v2 = (x = 0, y = 0) => new THREE.Vector2(x, y);

/** Where a necklace sits on one person, in world pixels (y up). */
export interface NeckFrame {
  /** Where the chain leaves the sides of the neck. */
  anchorL: V2;
  anchorR: V2;
  /** Centre of the neck at anchor height (the chain wraps behind it). */
  neckTop: V2;
  /** Lowest point of the chain (where a pendant hangs) before physics. */
  bottom: V2;
  /** Middle of the shoulder line (world px). */
  mid?: V2;
  /** Unit vector across the body, pointing screen-right when upright. */
  side: V2;
  /** Unit vector up the body. */
  up: V2;
  /** Projected shoulder width in pixels (shrinks when the person turns). */
  shoulderPx: number;
  /** Body size in pixels that stays stable when the person turns sideways. */
  sizeRef: number;
  pxPerIn: number;
  /** 0..1 confidence that the neck area is visible. */
  confidence: number;
  /** How far the body is turned (radians, + = facing toward `side`). */
  yaw?: number;
  /** Half the width of the neck itself (world px): the chain rests outside it. */
  neckHalf?: number;
  /** The head (centre and half-width, world px): hides the chain behind the jaw. */
  head?: { x: number; y: number; half: number };
}

/**
 * Fits a necklace to a person. `lm` are landmarks already converted to world
 * pixels (x right, y up). Returns null if the shoulders are not usable.
 */
export function neckFrameFromLandmarks(
  lm: Landmark[],
  lengthIn: number,
  /** Measured neck edges at the collar (world pixels), when the camera can see the neck. */
  measured?: { a: { x: number; y: number }; b: { x: number; y: number } } | null,
  /** Real scale from a depth camera (screen pixels per inch at the chest), when known. */
  metricPxPerIn?: number | null,
  /**
   * Steadier fit for live video: `bodySize` is the person's smoothed shoulder
   * width (world px), used instead of head-based guesses; `headPull` is how much
   * the head's sideways position moves the chain (the first app used 0.5);
   * `learned` turns the photo-trained model (which reads the face) on or off.
   */
  opts: { bodySize?: number | null; headPull?: number; learned?: boolean } = {},
): NeckFrame | null {
  const l = lm[LM.leftShoulder];
  const r = lm[LM.rightShoulder];
  const nose = lm[LM.nose];
  if (!l || !r || !nose) return null;
  const confidence = Math.min(l.v, r.v, Math.max(nose.v, 0.3));
  if (confidence < 0.35) return null;

  const mid = v2((l.x + r.x) / 2, (l.y + r.y) / 2);
  const across = v2(r.x - l.x, r.y - l.y);
  const shoulderPx = across.length();
  if (shoulderPx < 8) return null;
  across.normalize();

  // "up" is perpendicular to the shoulder line, toward the head.
  let up = v2(-across.y, across.x);
  if (up.dot(v2(nose.x - mid.x, nose.y - mid.y)) < 0) up = up.negate();
  const side = v2(up.y, -up.x); // right-handed: screen-right when upright

  // Shoulder width collapses when someone turns sideways; the nose-to-shoulder
  // distance doesn't. Facing the camera, that distance is roughly half the
  // shoulder width, so it only takes over once the person has turned.
  const headDist = Math.hypot(nose.x - mid.x, nose.y - mid.y);
  // Close up, the shoulders run off the edge of the picture and are
  // under-measured. Eye spacing stays reliable: adult shoulders are about four
  // times the distance between the outer corners of the eyes.
  const eyeL = lm[LM.leftEyeOuter];
  const eyeR = lm[LM.rightEyeOuter];
  const eyeRef = eyeL && eyeR && eyeL.v > 0.5 && eyeR.v > 0.5 ? Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y) * 4.0 : 0;
  // With depth (iPhone LiDAR) the real size is known; otherwise guess it from
  // typical adult proportions.
  const sizeRef = metricPxPerIn ? metricPxPerIn * fit.shoulderWidthIn : opts.bodySize || Math.max(shoulderPx, headDist * 1.6, eyeRef);
  const pxPerIn = sizeRef / fit.shoulderWidthIn;

  // The neck sits under the head, not always halfway between the shoulders
  // (people stand at an angle). Centre on the mouth, projected down the body.
  const m1 = lm[LM.mouthLeft];
  const m2 = lm[LM.mouthRight];
  const headX =
    m1 && m2 && m1.v > 0.4 && m2.v > 0.4 ? v2((m1.x + m2.x) / 2, (m1.y + m2.y) / 2) : v2(nose.x, nose.y);
  const centre = mid.clone().addScaledVector(side, headX.sub(mid).dot(side) * (opts.headPull ?? 0.5));
  centre.addScaledVector(up, fit.offsetY * sizeRef);

  // Neck width when it can't be measured: from the ears if visible (the neck is
  // roughly three quarters as wide as the head), otherwise from the shoulders.
  const e1 = lm[LM.leftEar];
  const e2 = lm[LM.rightEar];
  const earDist = e1 && e2 && e1.v > 0.5 && e2.v > 0.5 ? Math.abs((e1.x - e2.x) * side.x + (e1.y - e2.y) * side.y) : 0;
  let neckHalf =
    earDist > 0.15 * sizeRef
      ? earDist * 0.37 * (fit.neckHalfWidth / FIT_DEFAULTS.neckHalfWidth)
      : fit.neckHalfWidth * Math.max(shoulderPx, sizeRef * 0.6);
  let neckTop = centre.clone().addScaledVector(up, fit.neckAnchorUp * sizeRef);
  // The neck itself (what hides the back of the chain): about three quarters of
  // the head's width, never wider than where the chain rests.
  const realNeckHalf = earDist > 0.15 * sizeRef ? earDist * 0.37 : 0.12 * sizeRef;

  // The trained model (when loaded) knows from real photos where the chain
  // leaves the neck; the tuning sliders still nudge it.
  const learned = fitModel && opts.learned !== false ? predictChain(fitModel, lm) : null;
  if (learned) {
    const mc = v2((learned.L.x + learned.R.x) / 2, (learned.L.y + learned.R.y) / 2);
    const half = Math.hypot(learned.L.x - learned.R.x, learned.L.y - learned.R.y) / 2;
    if (half > 0.06 * sizeRef && half < 0.35 * sizeRef) {
      neckTop = mc.addScaledVector(up, (fit.neckAnchorUp - FIT_DEFAULTS.neckAnchorUp) * sizeRef + fit.offsetY * sizeRef);
      neckHalf = half * (fit.neckHalfWidth / FIT_DEFAULTS.neckHalfWidth);
      centre.addScaledVector(side, neckTop.clone().sub(centre).dot(side));
    }
  }

  // Prefer the measured neck: the chain then rests where the neck meets the
  // collar, at the real neck width. The tuning sliders still nudge it.
  if (measured) {
    const mc = v2((measured.a.x + measured.b.x) / 2, (measured.a.y + measured.b.y) / 2);
    const mHalf = Math.hypot(measured.a.x - measured.b.x, measured.a.y - measured.b.y) / 2;
    // Ignore readings that are far from where the body says the neck is.
    if (mc.distanceTo(neckTop) < 0.35 * sizeRef && mHalf > 0.06 * sizeRef && mHalf < 0.3 * sizeRef) {
      neckTop = mc
        .addScaledVector(up, (fit.neckAnchorUp - FIT_DEFAULTS.neckAnchorUp) * sizeRef + fit.offsetY * sizeRef + 0.01 * sizeRef);
      neckHalf = mHalf * 1.08 * (fit.neckHalfWidth / FIT_DEFAULTS.neckHalfWidth);
      // keep the drop centred under the measured neck
      centre.addScaledVector(side, neckTop.clone().sub(centre).dot(side));
    }
  }
  const anchorL = neckTop.clone().addScaledVector(side, -neckHalf);
  const anchorR = neckTop.clone().addScaledVector(side, neckHalf);

  // How far below the shoulder line the front of the chain hangs.
  // A short (choker-like, 16") chain sits just under the base of the neck as
  // a round U, like the fighter's white chain in the owner's photos; from 18"
  // on it hangs down the chest.
  const longDrop = (len: number) => fit.dropBaseIn + Math.max(0, len - 16) * fit.dropPerIn;
  const dropIn = lengthIn >= 18 ? longDrop(lengthIn) : THREE.MathUtils.lerp(1.0, longDrop(18), THREE.MathUtils.clamp((lengthIn - 16) / 2, 0, 1));
  const bottom = centre.clone().addScaledVector(up, -Math.max(0.2, dropIn) * pxPerIn);
  if (learned) {
    // The model learned how low a chain of the photos' usual length hangs on
    // this body; other lengths hang higher/lower by the difference.
    const photoLen = fitModel!.photoLengthIn ?? 24;
    const dropAt = (len: number) => (len >= 18 ? longDrop(len) : THREE.MathUtils.lerp(1.0, longDrop(18), THREE.MathUtils.clamp((len - 16) / 2, 0, 1)));
    const lb = v2(learned.B.x, learned.B.y).addScaledVector(up, -(dropAt(lengthIn) - dropAt(photoLen)) * pxPerIn);
    // Keep it centred under the neck; take the model's height.
    bottom.addScaledVector(up, lb.clone().sub(bottom).dot(up));
  }
  // A short chain can't hang above the collar it rests on.
  const minDrop = (lengthIn < 18 ? 0.2 : 0.35) * sizeRef;
  const drop = neckTop.clone().sub(bottom).dot(up);
  if (drop < minDrop) bottom.addScaledVector(up, drop - minDrop);

  // Turned body: the nose moves off the shoulder centre (facing the camera it's
  // in the middle). Kept gentle: it only decides how much of each side shows.
  const noseOff = v2(nose.x - mid.x, nose.y - mid.y).dot(side) / Math.max(shoulderPx, 0.5 * sizeRef);
  const yaw = THREE.MathUtils.clamp(noseOff * 1.2, -0.45, 0.45);

  // The head: between the ears when both are seen, otherwise around the eyes.
  const eyesMid = eyeL && eyeR ? v2((eyeL.x + eyeR.x) / 2, (eyeL.y + eyeR.y) / 2) : v2(nose.x, nose.y);
  const head =
    earDist > 0.15 * sizeRef
      ? { x: (e1.x + e2.x) / 2, y: (e1.y + e2.y) / 2, half: earDist / 2 }
      : { x: eyesMid.x, y: eyesMid.y, half: 0.24 * sizeRef };

  return {
    mid,
    head,
    anchorL, anchorR, neckTop, bottom, side, up, shoulderPx, sizeRef, pxPerIn, confidence, yaw,
    neckHalf: Math.min(realNeckHalf, neckHalf / 1.08),
  };
}

// ---------------------------------------------------------------------------
// Chain link styles. Sizes are multiples of the chain width (widthMm).

interface LinkLayer {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  scale: [number, number, number];
  z: number;
  /** Per-link colours, repeated along the chain (plastic chains). */
  colors?: THREE.Color[];
}
interface LinkStyle {
  layers: LinkLayer[];
  spacing: number;
  /** In-plane tilt relative to the chain direction (radians). */
  tilt: number;
  /** Alternating twist around the chain direction (radians). */
  twist: number;
  /** Real interlocking chain: every other link turned 90° (seen edge-on). */
  twist90?: boolean;
  /** Small link-to-link irregularity (radians), so it doesn't look computer-perfect. */
  jitter?: number;
  /** "v": hangs in a straight V to the pendant (heavy plastic links). */
  drape?: 'v' | 'u';
  /** Plastic chains hang their pendant from a black clip. */
  plastic?: boolean;
}

/**
 * Centre line of an oval ("stadium") chain link: two straight sides joined by
 * half circles. Long axis along X, outer length 1, outer width `w`, wire radius `r`.
 */
class StadiumCurve extends THREE.Curve<THREE.Vector3> {
  private R: number;
  private s: number;
  private total: number;
  constructor(w: number, r: number) {
    super();
    this.R = w / 2 - r;
    this.s = 0.5 - r - this.R;
    this.total = 4 * this.s + 2 * Math.PI * this.R;
  }
  getPoint(t: number, out = new THREE.Vector3()) {
    let d = t * this.total;
    const { R, s } = this;
    // top straight (right to left), left arc, bottom straight, right arc
    if (d < 2 * s) return out.set(s - d, R, 0);
    d -= 2 * s;
    if (d < Math.PI * R) {
      const a = Math.PI / 2 + d / R;
      return out.set(-s + R * Math.cos(a), R * Math.sin(a), 0);
    }
    d -= Math.PI * R;
    if (d < 2 * s) return out.set(-s + d, -R, 0);
    d -= 2 * s;
    const a = -Math.PI / 2 + d / R;
    return out.set(s + R * Math.cos(a), R * Math.sin(a), 0);
  }
}

/** One open oval link (as 3D-printed Popp chains), outer length 1 along X. */
const OVAL_LINK = { w: 0.52, r: 0.085 };
let ovalLinkGeometry: THREE.BufferGeometry | null = null;
function ovalLink() {
  ovalLinkGeometry ??= new THREE.TubeGeometry(new StadiumCurve(OVAL_LINK.w, OVAL_LINK.r), 48, OVAL_LINK.r, 10, true);
  return ovalLinkGeometry;
}

const geo = {
  torus: new THREE.TorusGeometry(0.5, 0.17, 8, 20),
  ellipsoid: new THREE.SphereGeometry(0.5, 12, 8),
  sphere: new THREE.SphereGeometry(0.5, 14, 10),
  box: new THREE.BoxGeometry(1, 1, 1),
  stone: new THREE.IcosahedronGeometry(0.5, 0),
  setting: new THREE.CylinderGeometry(0.62, 0.62, 0.4, 12).rotateX(Math.PI / 2),
};

async function linkStyle(chain: ChainItem): Promise<LinkStyle> {
  const metal = metalMaterial(chain.metal);
  switch (chain.style) {
    case 'plastic-link': {
      const colors = (chain.colors?.length ? chain.colors : ['#f2c200']).map((c) => new THREE.Color(c));
      // Interlocking links: each one starts inside the previous one, so the
      // pitch is the inner length (outer length minus two wire thicknesses).
      return {
        layers: [{ geometry: ovalLink(), material: plasticMaterial(), scale: [1, 1, 1], z: 0, colors }],
        spacing: 1 - 4 * OVAL_LINK.r,
        tilt: 0,
        twist: 0,
        twist90: true,
        jitter: 0.07,
        drape: 'v',
        plastic: true,
      };
    }
    case 'rope':
      return { layers: [{ geometry: geo.ellipsoid, material: metal, scale: [1.5, 0.45, 0.45], z: 0 }], spacing: 0.3, tilt: 0.7, twist: 0 };
    case 'box':
      return { layers: [{ geometry: geo.box, material: metal, scale: [0.82, 0.82, 0.82], z: 0 }], spacing: 1.0, tilt: 0, twist: 0.25 };
    case 'tennis':
      return {
        layers: [
          { geometry: geo.setting, material: metal, scale: [1, 1, 1], z: -0.2 },
          { geometry: geo.stone, material: stoneMaterial(), scale: [0.95, 0.95, 0.6], z: 0.15 },
        ],
        spacing: 1.08,
        tilt: 0,
        twist: 0,
      };
    case 'bead':
      return { layers: [{ geometry: geo.sphere, material: metal, scale: [0.95, 0.95, 0.95], z: 0 }], spacing: 1.3, tilt: 0, twist: 0 };
    case 'custom':
      if (chain.linkModel) {
        const g = await loadLinkGeometry(chain.linkModel);
        return { layers: [{ geometry: g, material: metal, scale: [1.4, 1.4, 1.4], z: 0 }], spacing: chain.linkSpacing ?? 0.9, tilt: 0, twist: 0 };
      }
    // falls through to cuban if no model was given
    case 'cuban':
    default:
      return { layers: [{ geometry: geo.torus, material: metal, scale: [1.25, 0.95, 0.6], z: 0 }], spacing: 0.78, tilt: 0, twist: 0.5 };
  }
}

const MAX_LINKS = 900;

// Scratch objects reused every frame.
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qt = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const Z = new THREE.Vector3(0, 0, 1);
const _c = new THREE.Color();
const WHITE = new THREE.Color(1, 1, 1);
const X = new THREE.Vector3(1, 0, 0);
const _tx = new THREE.Vector3();
const _ny = new THREE.Vector3();
const _nz = new THREE.Vector3();
const _basis = new THREE.Matrix4();

function bezier(p0: V2, p1: V2, p2: V2, p3: V2, t: number, out: V2) {
  const u = 1 - t;
  out.set(
    u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  );
  return out;
}

/** Instanced meshes for one link layer. */
interface LayerMeshes {
  front: THREE.InstancedMesh;
  back: THREE.InstancedMesh;
  frontShadow: THREE.InstancedMesh;
  backShadow: THREE.InstancedMesh;
}

const MAIN_POINTS = 48;
const WRAP_POINTS = 24;
/** Depth (world px toward the camera) of the chain lying on the chest. */
const FRONT_Z = 10;
/** Where round the neck (radians from straight ahead) the chain leaves it to hang down the front. */
const LEAVE_ANGLE = Math.PI / 2;
/** Front follows real chains: measured on 25 front-facing owner photos, a chain
 * halfway down is 0.87x as wide as at the neck (held-out 8: 0.83); the old
 * curve gave 1.3-1.5 (metal) and 0.7 (plastic V). Elliptical sides; a pendant
 * pulls the last third into a V. ?realShape=0 gives the old curve. */
const REAL_SHAPE = typeof location === 'undefined' || new URLSearchParams(location.search).get('realShape') !== '0';

/** Invisible stand-in for the neck: writes depth only, so links behind it are hidden. */
const neckProxyMaterial = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true });
const neckProxyGeometry = new THREE.CylinderGeometry(1, 1, 1, 32, 1, false);
const headProxyGeometry = new THREE.SphereGeometry(1, 24, 16);

function quad(p0: V2, p1: V2, p2: V2, t: number, out: V2) {
  const u = 1 - t;
  return out.set(u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x, u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y);
}

/**
 * One person's necklace: chain links, bail ring and pendant.
 *
 * The chain is one closed loop in 3D: round the back of the neck (resting
 * on the base of the neck, higher at the back than the front), forward round
 * each side, then down the chest to the clip. An invisible neck-shaped
 * column, sized to the person, hides the links that pass behind the neck, so
 * the chain is seen coming out from behind the neck on both sides. Links turn
 * edge-on as they go round, like a real chain.
 */
export class NecklaceRig {
  readonly group = new THREE.Group();
  private meshes: LayerMeshes[] = [];
  private pendantShadow: THREE.Object3D | null = null;
  private style: LinkStyle | null = null;
  private chain: ChainItem | null = null;
  private pendantItem: PendantItem | null = null;
  private pendant: THREE.Object3D | null = null;
  private bail: THREE.Mesh;
  /** Plastic chains: the keyring + swivel clip the pendant hangs from (sizes in inches). */
  private hardware = new THREE.Group();
  private loadToken = 0;
  private pos: V2 | null = null;
  private vel = v2();
  /** Curve points (x, y in world px; z toward the camera): [wrap left][main front][wrap right]. */
  private curve = Array.from({ length: WRAP_POINTS * 2 + MAIN_POINTS + 1 }, () => new THREE.Vector3());
  /** Which way each link's flat face points (out from the neck, or at the camera on the chest). */
  private normals = Array.from({ length: WRAP_POINTS * 2 + MAIN_POINTS + 1 }, () => new THREE.Vector3());
  private neckProxy = new THREE.Mesh(neckProxyGeometry, neckProxyMaterial);
  private headProxy = new THREE.Mesh(headProxyGeometry, neckProxyMaterial);

  constructor() {
    for (const m of [this.neckProxy, this.headProxy]) {
      m.renderOrder = -1;
      m.frustumCulled = false;
      this.group.add(m);
    }
    this.bail = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.14, 8, 18), metalMaterial('gold'));
    this.bail.visible = false;
    this.bail.renderOrder = 3;
    this.group.add(this.bail);
    // The real Popp hardware: a black split keyring (about 1" across) through the
    // last link, then a swivel clip whose hook goes through the pendant's hole.
    const dark = metalMaterial('black');
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.045, 10, 40), dark);
    ring.position.y = -0.45;
    ring.rotation.y = 0.5;
    const eye = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.04, 8, 20), dark);
    eye.position.y = -1.05;
    eye.rotation.y = Math.PI / 2;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.32, 14), dark);
    barrel.position.y = -1.32;
    const hook = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.6, 6, 12), dark);
    hook.position.y = -1.85;
    const hookEye = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.045, 8, 20), dark);
    hookEye.position.y = -2.25;
    this.hardware.add(ring, eye, barrel, hook, hookEye);
    this.hardware.visible = false;
    this.hardware.renderOrder = 3;
    this.hardware.traverse((o) => (o.renderOrder = 3));
    this.group.add(this.hardware);
  }

  get chainId() {
    return this.chain?.id ?? null;
  }
  get pendantId() {
    return this.pendantItem?.id ?? null;
  }

  private allMeshes() {
    return this.meshes.flatMap((m) => [m.front, m.back, m.frontShadow, m.backShadow]);
  }

  async set(chain: ChainItem | null, pendant: PendantItem | null) {
    const token = ++this.loadToken;
    if (chain?.id !== this.chain?.id) {
      const style = chain ? await linkStyle(chain) : null;
      if (token !== this.loadToken) return;
      this.allMeshes().forEach((m) => {
        this.group.remove(m);
        m.dispose();
      });
      this.meshes = [];
      this.style = style;
      this.chain = chain;
      if (style) {
        for (const layer of style.layers) {
          const make = (mat: THREE.Material, order: number) => {
            const m = new THREE.InstancedMesh(layer.geometry, mat, MAX_LINKS);
            m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            m.count = 0;
            m.frustumCulled = false;
            m.renderOrder = order;
            this.group.add(m);
            return m;
          };
          this.meshes.push({
            backShadow: make(shadowMaterial(), 0),
            back: make(layer.material, 1),
            frontShadow: make(shadowMaterial(), 1),
            front: make(layer.material, 2),
          });
        }
      }
      this.bail.material = style?.plastic ? plasticMaterial('#151515') : metalMaterial(chain?.metal);
    }
    if (pendant?.id !== this.pendantItem?.id) {
      const obj = pendant ? await loadPendant(pendant) : null;
      if (token !== this.loadToken) return;
      if (this.pendant) this.group.remove(this.pendant);
      if (this.pendantShadow) this.group.remove(this.pendantShadow);
      this.pendant = obj;
      this.pendantItem = pendant;
      // The pendant keeps fixed studio lighting even when the chain reflects
      // the live room or scene: the logo must always read clearly.
      if (obj && studioEnvironment) {
        obj.traverse((o) => {
          const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
          if (m && 'envMap' in m) {
            const own = m.clone();
            own.envMap = studioEnvironment;
            (o as THREE.Mesh).material = own;
          }
        });
      }
      this.pendantShadow = null;
      if (obj) {
        const shadow = obj.clone(true);
        shadow.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) {
            (o as THREE.Mesh).material = shadowMaterial();
            o.renderOrder = 1;
          }
        });
        obj.traverse((o) => (o.renderOrder = 3));
        this.pendantShadow = shadow;
        this.group.add(shadow, obj);
      }
      if (pendant?.bailMetal) this.bail.material = metalMaterial(pendant.bailMetal);
    }
  }

  get isEmpty() {
    return !this.chain && !this.pendantItem;
  }

  /** The chain's shape relative to the body, smoothed (see steady()). */
  private shape: number[] | null = null;
  private size = 0;

  /**
   * The body moves the chain straight away, but its shape on the body (how
   * wide, how high, how far it hangs) settles over ~0.2 s: the neck width and
   * height are re-measured every picture and would otherwise make the chain
   * twitch while the person stands still.
   */
  /** The fit as drawn this frame (after smoothing), for self-tests. */
  shown: NeckFrame | null = null;
  private steady(f: NeckFrame, dt: number): NeckFrame {
    if (!f.mid) return f;
    const { mid, side, up, sizeRef } = f;
    const toBody = (p: V2) => [p.clone().sub(mid).dot(side) / sizeRef, p.clone().sub(mid).dot(up) / sizeRef];
    const cur = [
      ...toBody(f.anchorL),
      ...toBody(f.anchorR),
      ...toBody(f.neckTop),
      ...toBody(f.bottom),
      (f.neckHalf ?? 0) / sizeRef,
      f.yaw ?? 0,
      ...(f.head ? [...toBody(v2(f.head.x, f.head.y)), f.head.half / sizeRef] : [0, 0, 0]),
    ];
    // A big jump (someone new, a re-fit) is taken at once.
    if (!this.shape || this.shape.length !== cur.length || Math.abs(cur[0] - this.shape[0]) > 0.25 || Math.abs(cur[7] - this.shape[7]) > 0.4) this.shape = cur;
    else {
      const k = 1 - Math.exp(-Math.min(dt, 0.1) / 0.12);
      this.shape = this.shape.map((v, i) => v + (cur[i] - v) * k);
    }
    // The person's size (how big the chain is drawn) also changes smoothly:
    // it comes from depth when the phone has a reading and from the body's
    // proportions otherwise, and flipping between them made the chain jump.
    if (!this.size || Math.abs(Math.log(sizeRef / this.size)) > 0.5) this.size = sizeRef;
    else this.size += (sizeRef - this.size) * (1 - Math.exp(-Math.min(dt, 0.1) / 0.25));
    const size = this.size;
    const s = this.shape;
    const fromBody = (x: number, y: number) => mid.clone().addScaledVector(side, x * size).addScaledVector(up, y * size);
    return {
      ...f,
      sizeRef: size,
      pxPerIn: f.pxPerIn * (size / sizeRef),
      anchorL: fromBody(s[0], s[1]),
      anchorR: fromBody(s[2], s[3]),
      neckTop: fromBody(s[4], s[5]),
      bottom: fromBody(s[6], s[7]),
      neckHalf: f.neckHalf !== undefined ? s[8] * size : undefined,
      yaw: s[9],
      head: f.head ? { ...(() => { const h = fromBody(s[10], s[11]); return { x: h.x, y: h.y }; })(), half: s[12] * size } : undefined,
    };
  }

  /** Position everything for this frame. `frame` null hides the necklace. */
  update(rawFrame: NeckFrame | null, dt: number, surface: SurfaceFn | null = null) {
    this.group.visible = !!rawFrame && !this.isEmpty;
    if (!rawFrame) {
      this.pos = null;
      this.shape = null;
      this.size = 0;
      return;
    }
    const frame = this.steady(rawFrame, dt);
    this.shown = frame;

    // Spring physics so the pendant swings a little when the person moves.
    if (!this.pos || this.pos.distanceTo(frame.bottom) > frame.shoulderPx * 0.8) {
      this.pos = frame.bottom.clone();
      this.vel.set(0, 0);
    } else {
      const k = 160;
      const c = 15;
      const h = Math.min(dt, 1 / 30);
      const ax = k * (frame.bottom.x - this.pos.x) - c * this.vel.x;
      const ay = k * (frame.bottom.y - this.pos.y) - c * this.vel.y;
      this.vel.x += ax * h;
      this.vel.y += ay * h;
      this.pos.addScaledVector(this.vel, h);
    }
    const bottom = this.pos;
    const { side, up, shoulderPx, pxPerIn, sizeRef } = frame;
    const hasPendant = !!this.pendant;

    // Front: two cubic Bézier halves from each side of the neck down to the
    // lowest point. The chain spreads over the collarbones, then curves in; a
    // pendant's weight pulls the bottom into more of a V.
    const depth = Math.max(1, frame.neckTop.clone().sub(bottom).dot(up));
    // Heavy links hang in a V, except a short chain which can only make a U.
    const vShape = this.style?.drape === 'v' && depth > 0.55 * shoulderPx;
    const spread = vShape
      ? // Heavy links fall almost straight from the neck to the clip; only the
        // bottom rounds off (more of a U without a pendant).
        Math.min(0.22 * shoulderPx, 0.3 * depth) * (hasPendant ? 0.38 : 0.75)
      : Math.min(0.3 * shoulderPx, 0.55 * depth) * (hasPendant ? 0.72 : 1);
    const half = MAIN_POINTS / 2;
    const tmp = v2();
    // Real Popp chains (about 100 of the owner's photos) hug the neck: the
    // links sit just outside the neck edges (0.34–0.40 × shoulder width across),
    // climb a third to half of the way up the neck and go round the back at the
    // collar line. anchorFlare moves them out a little.
    const flare = fit.anchorFlare;
    const C = frame.neckTop;
    const yaw = frame.yaw ?? 0;
    // Where the chain leaves the neck on each side, in body coordinates
    // (across, up) from the neck centre.
    const anchors = [-1, 1].map((s) => {
      const edge = s < 0 ? frame.anchorL : frame.anchorR;
      const a = edge
        .clone()
        .addScaledVector(edge.clone().sub(C), flare)
        .addScaledVector(up, -flare * 0.12 * sizeRef);
      const rel = a.clone().sub(C);
      return { s, a, x: rel.dot(side), u: rel.dot(up) };
    });
    // The loop round the neck: it passes through both anchors (LEAVE_ANGLE in
    // front of the sides), is a little wider than the neck there, and rises
    // toward the back (the base of the neck is higher at the back).
    const radius = (k: (typeof anchors)[number]) => Math.abs(k.x) / Math.max(0.35, Math.abs(Math.sin(k.s * LEAVE_ANGLE + yaw)));
    const rAvg = (radius(anchors[0]) + radius(anchors[1])) / 2;
    const uAvg = (anchors[0].u + anchors[1].u) / 2;
    const rz = rAvg * 0.9;
    const zc = -rz;
    const rise = fit.wrapUp * 3.5 * sizeRef;
    const ringPoint = (k: (typeof anchors)[number], theta: number, out: THREE.Vector3, nrm: THREE.Vector3) => {
      const w = (theta - LEAVE_ANGLE) / (Math.PI - LEAVE_ANGLE);
      const r = THREE.MathUtils.lerp(radius(k), rAvg, w);
      const phi = k.s * theta + yaw;
      const x = r * Math.sin(phi);
      const u = THREE.MathUtils.lerp(k.u, uAvg, w) + (rise * (Math.cos(LEAVE_ANGLE) - Math.cos(theta))) / 2;
      out.set(C.x + side.x * x + up.x * u, C.y + side.y * x + up.y * u, zc + rz * Math.cos(phi));
      nrm.set(side.x * Math.sin(phi), side.y * Math.sin(phi), Math.cos(phi)).normalize();
      return out;
    };
    const anchorZ: number[] = [];
    const anchorN: THREE.Vector3[] = [];
    const mid = anchors[0].a.clone().add(anchors[1].a).multiplyScalar(0.5);
    for (const k of anchors) {
      const { s, a } = k;
      const n0 = new THREE.Vector3();
      anchorZ.push(ringPoint(k, LEAVE_ANGLE, new THREE.Vector3(), n0).z);
      anchorN.push(n0);
      // Front: two cubic Bézier halves from each side of the neck down to the
      // lowest point. V (heavy plastic links): each side is nearly a straight
      // line from the neck to the clip, only rounding off just above the bottom.
      const neckHalfHere = a.distanceTo(C);
      const p1 = vShape
        ? a.clone().lerp(bottom, 0.3).addScaledVector(side, s * 0.45 * neckHalfHere)
        : a.clone().addScaledVector(side, s * 0.15 * shoulderPx).addScaledVector(up, -0.3 * depth);
      const p2 = vShape
        ? a.clone().lerp(bottom, 0.85).addScaledVector(side, s * spread * 0.25).addScaledVector(up, 0.02 * depth)
        : bottom.clone().addScaledVector(side, s * spread).addScaledVector(up, (hasPendant ? 0.16 : 0.08) * depth);
      for (let i = 0; i <= half; i++) {
        const tt = i / half;
        if (REAL_SHAPE) {
          let w = Math.sqrt(Math.max(0, 1 - tt * tt));
          if (hasPendant) w = Math.min(w, (1 - tt) * 3);
          tmp.set(mid.x + (a.x - mid.x) * w + (bottom.x - mid.x) * tt, mid.y + (a.y - mid.y) * w + (bottom.y - mid.y) * tt);
        } else bezier(a, p1, p2, bottom, tt, tmp);
        // Coming forward off the neck onto the chest, and turning to face the camera.
        const f = THREE.MathUtils.smoothstep(i / half, 0, 0.18);
        const idx = WRAP_POINTS + (s < 0 ? i : MAIN_POINTS - i);
        this.curve[idx].set(tmp.x, tmp.y, THREE.MathUtils.lerp(anchorZ.at(-1)!, FRONT_Z, f));
        this.normals[idx].copy(n0).lerp(Z, f).normalize();
      }
      // Back: from the anchor round the side and behind the neck to the middle of the back.
      for (let i = 1; i <= WRAP_POINTS; i++) {
        const theta = LEAVE_ANGLE + ((Math.PI - LEAVE_ANGLE) * i) / WRAP_POINTS;
        const idx = s < 0 ? WRAP_POINTS - i : WRAP_POINTS + MAIN_POINTS + i;
        ringPoint(k, theta, this.curve[idx], this.normals[idx]);
      }
    }

    // The neck column, from just under the loop up past the jaw.
    const neckR = frame.neckHalf ?? (0.75 * (Math.abs(anchors[0].x) + Math.abs(anchors[1].x))) / 2;
    const bottomU = uAvg - 0.3 * rise;
    const height = 0.9 * sizeRef;
    const centre = C.clone().addScaledVector(up, bottomU + height / 2);
    this.neckProxy.position.set(centre.x, centre.y, zc);
    this.neckProxy.rotation.set(0, 0, Math.atan2(up.y, up.x) - Math.PI / 2);
    this.neckProxy.scale.set(neckR, height, neckR * 0.9);
    // The head, down to the chin.
    this.headProxy.visible = !!frame.head;
    if (frame.head) {
      const h = frame.head;
      this.headProxy.position.set(h.x, h.y, zc);
      this.headProxy.rotation.set(0, 0, Math.atan2(up.y, up.x) - Math.PI / 2);
      this.headProxy.scale.set(h.half, h.half * 1.6, h.half);
    }

    this.layoutLinks(frame, surface);

    // Pendant + bail.
    const angle = Math.atan2(side.y, side.x);
    const swing = THREE.MathUtils.clamp(-(bottom.clone().sub(frame.bottom).dot(side) / shoulderPx) * 2.2, -0.35, 0.35);
    const widthPx = (this.chain?.widthMm ?? 4) * fit.chainScale * (pxPerIn / 25.4);
    // Plastic chains: the pendant hangs from a black clip about an inch across.
    const bailR = this.style?.plastic ? 0.5 * pxPerIn * fit.chainScale : Math.max(widthPx * 1.1, 0.12 * pxPerIn);
    const keyring = !!this.style?.plastic;
    this.bail.visible = hasPendant && !keyring;
    this.hardware.visible = hasPendant && keyring;
    if (hasPendant && this.pendant && this.pendantItem) {
      const hang = v2(Math.sin(swing), -Math.cos(swing)).rotateAround(v2(), angle);
      this.bail.position.set(bottom.x + hang.x * bailR * 0.6, bottom.y + hang.y * bailR * 0.6, 14);
      this.bail.rotation.set(0, 1.15, angle + swing, 'ZYX');
      this.bail.scale.setScalar(bailR * 2);
      // Keyring + clip: about 2.3" from the last link to the pendant's hole.
      const hwIn = 2.3 * fit.chainScale;
      if (keyring) {
        this.hardware.position.set(bottom.x, bottom.y, 14);
        this.hardware.rotation.set(0, 0, angle + swing);
        this.hardware.scale.setScalar(pxPerIn * fit.chainScale);
      }
      const top = v2(bottom.x, bottom.y).addScaledVector(
        hang,
        keyring ? (hwIn + Math.max(0, (this.pendantItem.dropIn ?? 0) - 1.15)) * pxPerIn : bailR * 1.5 + (this.pendantItem.dropIn ?? 0) * pxPerIn,
      );
      this.pendant.position.set(top.x, top.y, 20);
      // The pendant turns with the body (round its hanging cord), so a turned
      // customer sees it side-on, and its black back when turned far.
      this.pendant.rotation.set(0, (frame.yaw ?? 0) * 1.4 + THREE.MathUtils.degToRad(config.pendantTurn), angle + swing, 'ZYX');
      this.pendant.scale.setScalar(this.pendantItem.sizeIn * fit.pendantScale * pxPerIn);
      if (this.pendantShadow) {
        const off = Math.max(1.5, Math.min(widthPx, 0.3 * pxPerIn) * 0.6);
        this.pendantShadow.position.set(top.x + off * 0.4, top.y - off, 5);
        this.pendantShadow.rotation.copy(this.pendant.rotation);
        this.pendantShadow.scale.copy(this.pendant.scale).multiplyScalar(1.04);
      }
    }
  }

  private layoutLinks(frame: NeckFrame, surface: SurfaceFn | null) {
    if (!this.style || !this.chain || !this.meshes.length) {
      this.allMeshes().forEach((m) => (m.count = 0));
      return;
    }
    const widthPx = Math.max(1.4, this.chain.widthMm * fit.chainScale * (frame.pxPerIn / 25.4));
    const spacing = Math.max(0.8, this.style.spacing * widthPx);
    const pts = this.curve;
    const nrms = this.normals;
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
    const total = cum[cum.length - 1];
    // Arc positions where the front part starts and ends.
    const frontStart = cum[WRAP_POINTS];
    const frontEnd = cum[WRAP_POINTS + MAIN_POINTS];

    const counts = { front: 0, back: 0 };
    const total0 = Math.min(MAX_LINKS, Math.floor(total / spacing));
    // A chain lying on clothing casts a tight shadow just below it. Scale it by
    // the thickness of the material, not the link length (big plastic links
    // are long but only ~1 cm thick).
    const thickPx = this.style.plastic ? widthPx * OVAL_LINK.r * 2 : widthPx;
    const shadowOff = Math.max(1.2, thickPx * 0.45);
    const shadowGrow = this.style.plastic ? 1.03 : 1.12;
    // Start half a link in from the middle of the back so the two sides meet evenly.
    const offset = (total - total0 * spacing) / 2;
    let seg = 1;
    for (let n = 0; n < total0; n++) {
      const d = offset + (n + 0.5) * spacing;
      while (seg < pts.length - 1 && cum[seg] < d) seg++;
      const isBack = d < frontStart || d > frontEnd;
      const a = pts[seg - 1];
      const b = pts[seg];
      const t = (d - cum[seg - 1]) / Math.max(1e-6, cum[seg] - cum[seg - 1]);
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      const z = a.z + (b.z - a.z) * t;
      // Link frame: long axis along the chain (3D), flat face out from the
      // neck (edge-on at the sides of the neck) or toward the camera on the chest.
      _tx.subVectors(b, a).normalize();
      _nz.lerpVectors(nrms[seg - 1], nrms[seg], t);
      _nz.addScaledVector(_tx, -_nz.dot(_tx));
      if (_nz.lengthSq() < 1e-6) _nz.copy(Z);
      _nz.normalize();
      _ny.crossVectors(_nz, _tx);
      _basis.makeBasis(_tx, _ny, _nz);
      _q.setFromRotationMatrix(_basis);
      const wobble = this.style.jitter ? this.style.jitter * Math.sin(n * 12.9898 + 0.5) : 0;
      _q.multiply(_qt.setFromAxisAngle(Z, this.style.tilt + wobble));
      // Lie on the body: turn the link about the chain direction so it faces
      // along the surface normal, and darken it as it turns away.
      let shade = 1;
      if (surface && !isBack) {
        const nrm = surface(x, y);
        if (nrm) {
          const across = THREE.MathUtils.clamp(nrm.x * -_tx.y + nrm.y * _tx.x, -0.9, 0.9);
          _q.multiply(_qt.setFromAxisAngle(X, -Math.asin(across)));
          shade = 0.55 + 0.45 * nrm.z;
        }
      }
      // Going round the back of the neck it is a little in shadow.
      if (isBack) shade *= 0.72 + 0.28 * Math.max(0, _nz.z);
      if (this.style.twist90) {
        // Flat links face out; the ones between them are seen edge-on,
        // turned a little so they don't look like flat bars.
        if (n % 2) _q.multiply(_qt.setFromAxisAngle(X, Math.PI / 2 - 0.35 + wobble * 2));
        else if (wobble) _q.multiply(_qt.setFromAxisAngle(X, wobble * 3));
      } else if (this.style.twist) _q.multiply(_qt.setFromAxisAngle(X, n % 2 ? this.style.twist : -this.style.twist));
      const i = isBack ? counts.back++ : counts.front++;
      this.style.layers.forEach((layer, li) => {
        const set = this.meshes[li];
        _s.set(layer.scale[0] * widthPx, layer.scale[1] * widthPx, layer.scale[2] * widthPx);
        _p.set(x, y, z).addScaledVector(_nz, layer.z * widthPx);
        _m.compose(_p, _q, _s);
        (isBack ? set.back : set.front).setMatrixAt(i, _m);
        _c.copy(layer.colors ? layer.colors[n % layer.colors.length] : WHITE).multiplyScalar(shade);
        (isBack ? set.back : set.front).setColorAt(i, _c);
        // Shadow just below the link, on whatever it lies on.
        _p.set(x + shadowOff * 0.35, y - shadowOff, isBack ? z - 1 : 2);
        _s.multiplyScalar(shadowGrow);
        _m.compose(_p, _q, _s);
        (isBack ? set.backShadow : set.frontShadow).setMatrixAt(i, _m);
      });
    }
    for (const set of this.meshes) {
      set.front.count = set.frontShadow.count = counts.front;
      set.back.count = set.backShadow.count = counts.back;
      for (const m of [set.front, set.back, set.frontShadow, set.backShadow]) {
        m.instanceMatrix.needsUpdate = true;
        if (m.instanceColor) m.instanceColor.needsUpdate = true;
      }
    }
  }

  dispose() {
    this.loadToken++;
    this.allMeshes().forEach((m) => m.dispose());
    this.group.removeFromParent();
  }
}
