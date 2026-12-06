// Hides jewelry where something is in front of it.
//
// MediaPipe's multiclass selfie segmenter labels every camera pixel as
// background / hair / body skin / face skin / clothes / other. The mask
// texture has two channels:
//   R = hair or face skin  → hides ALL jewelry (beards, long hair, chin)
//   G = body skin          → hides only the "back" pieces of the chain that
//                            wrap around behind the neck, so the chain vanishes
//                            exactly at each person's real neck edge.
import * as THREE from 'three';
import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';
import type { SegFrame } from './neckprobe';

const HAIR = 1;
const FACE_SKIN = 3;
const BODY_SKIN = 2;

/** Shared by every jewelry material (see patchMaterial). */
export const occlusionUniforms = {
  uOccMask: { value: null as THREE.Texture | null },
  uOccOn: { value: 0 },
  /** Maps gl_FragCoord (device pixels) to mask UV: uv = frag.xy * map.xz + map.yw */
  uOccMap: { value: new THREE.Vector4(0, 0, 0, 0) },
  /** From the iPhone's LiDAR: things nearer than a person's chest (arms, hands). */
  uDepthMask: { value: null as THREE.Texture | null },
  uDepthOn: { value: 0 },
  /** Fun props: where the camera sees the person's body, face or clothes (not hair or background). Hides wig hair that hangs behind the neck. */
  uBodyMask: { value: null as THREE.Texture | null },
};

/**
 * Latest "is this a person?" mask for background replacement (background.ts):
 * two bytes per pixel, R = person (0..255, soft when the segmenter gives
 * confidences), G = skin (face or body). Row 0 = top of the camera picture.
 */
export const personMask = { version: 0, w: 0, h: 0, data: null as Uint8Array | null };

let depthTex: THREE.DataTexture | null = null;
/** Hides jewelry wherever `data` is 255 (whole-picture mask, row 0 = top). */
export function setDepthMask(mask: { w: number; h: number; data: Uint8Array } | null) {
  if (!mask) {
    occlusionUniforms.uDepthOn.value = 0;
    return;
  }
  if (!depthTex || depthTex.image.width !== mask.w || depthTex.image.height !== mask.h) {
    depthTex?.dispose();
    depthTex = new THREE.DataTexture(new Uint8Array(mask.w * mask.h), mask.w, mask.h, THREE.RedFormat, THREE.UnsignedByteType);
    depthTex.minFilter = THREE.LinearFilter;
    depthTex.magFilter = THREE.LinearFilter;
    depthTex.wrapS = depthTex.wrapT = THREE.ClampToEdgeWrapping;
    depthTex.unpackAlignment = 1;
  }
  (depthTex.image.data as Uint8Array).set(mask.data);
  depthTex.needsUpdate = true;
  occlusionUniforms.uDepthMask.value = depthTex;
  occlusionUniforms.uDepthOn.value = 1;
}

/**
 * Adds the occlusion fade to a material (call once per material).
 * `back` = pieces behind the neck, which skin also hides.
 */
export function patchMaterial<T extends THREE.Material>(mat: T, back = false): T {
  mat.transparent = true;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, occlusionUniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        `uniform sampler2D uOccMask;
uniform float uOccOn;
uniform vec4 uOccMap;
uniform sampler2D uDepthMask;
uniform float uDepthOn;
void main() {`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
if (uOccOn > 0.5 || uDepthOn > 0.5) {
  vec2 occUv = vec2(gl_FragCoord.x * uOccMap.x + uOccMap.y, gl_FragCoord.y * uOccMap.z + uOccMap.w);
  float occ = 0.0;
  if (uOccOn > 0.5) {
    vec2 occTex = texture2D(uOccMask, occUv).rg;
    occ = ${back ? 'max(occTex.r, occTex.g)' : 'occTex.r'};
  }
  if (uDepthOn > 0.5) occ = max(occ, texture2D(uDepthMask, occUv).r);
  gl_FragColor.a *= 1.0 - smoothstep(0.35, 0.75, occ);
  if (gl_FragColor.a < 0.02) discard;
}`,
      );
  };
  mat.customProgramCacheKey = () => (back ? 'occlusion-v3-back' : 'occlusion-v3-front');
  return mat;
}

/** True once a segmentation mask is available (back pieces can then be shown). */
export const occlusionActive = () => occlusionUniforms.uOccOn.value > 0.5;

export class Occluder {
  private segmenter: ImageSegmenter | null = null;
  private lastTs = -1;
  private tex: THREE.DataTexture | null = null;
  private buf: Uint8Array | null = null;
  private bodyTex: THREE.DataTexture | null = null;
  /** Latest per-pixel labels (for measuring necks), or null. */
  seg: SegFrame | null = null;
  segAt = 0;

  async init() {
    const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe/wasm`);
    const options = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}mediapipe/selfie_multiclass_256x256.tflite`, delegate },
      runningMode: 'VIDEO' as const,
      outputCategoryMask: true,
      outputConfidenceMasks: true,
    });
    try {
      this.segmenter = await ImageSegmenter.createFromOptions(fileset, options('GPU'));
    } catch (err) {
      console.warn('GPU segmentation unavailable, falling back to CPU', err);
      this.segmenter = await ImageSegmenter.createFromOptions(fileset, options('CPU'));
    }
  }

  get ready() {
    return !!this.segmenter;
  }

  /**
   * Hands and forearms (from body pose, image-normalized): skin inside these
   * capsules is in FRONT of the chest, so it hides all jewelry — a thumbs-up
   * or a hand on the chest covers the chain like it would in real life.
   * Set by the app each frame; used when the next mask arrives.
   */
  arms: { ax: number; ay: number; bx: number; by: number; r: number }[] = [];

  /** Segments one frame and updates the mask texture. */
  update(source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement, nowMs: number, matte?: { w: number; h: number; data: Uint8Array } | null) {
    if (!this.segmenter) return;
    const ts = Math.max(nowMs, this.lastTs + 1);
    this.lastTs = ts;
    const result = this.segmenter.segmentForVideo(source, ts);
    const mask = result.categoryMask;
    if (!mask) return;
    const bg = result.confidenceMasks?.[0];
    let person: Uint8Array | undefined;
    if (bg) {
      const f = bg.getAsFloat32Array();
      person = new Uint8Array(f.length);
      for (let i = 0; i < f.length; i++) person[i] = (1 - f[i]) * 255;
    }
    // A better person cut-out (video matting), when given at the same size, replaces the soft mask.
    if (matte && matte.w === mask.width && matte.h === mask.height) person = matte.data;
    this.apply(mask.getAsUint8Array(), mask.width, mask.height, nowMs, person);
    mask.close();
    result.confidenceMasks?.forEach((m) => m.close());
  }

  /** Uses labels computed elsewhere (a worker). `person` = soft person mask (0..255), if known. */
  apply(labels: Uint8Array, width: number, height: number, nowMs: number, person?: Uint8Array) {
    updatePersonMask(labels, width, height, person);
    if (!this.tex || this.tex.image.width !== width || this.tex.image.height !== height) {
      this.tex?.dispose();
      this.buf = new Uint8Array(width * height * 2);
      this.tex = new THREE.DataTexture(this.buf, width, height, THREE.RGFormat, THREE.UnsignedByteType);
      this.tex.minFilter = THREE.LinearFilter;
      this.tex.magFilter = THREE.LinearFilter;
      this.tex.wrapS = this.tex.wrapT = THREE.ClampToEdgeWrapping;
      this.tex.unpackAlignment = 1;
      this.bodyTex?.dispose();
      this.bodyTex = new THREE.DataTexture(new Uint8Array(width * height), width, height, THREE.RedFormat, THREE.UnsignedByteType);
      this.bodyTex.minFilter = THREE.LinearFilter;
      this.bodyTex.magFilter = THREE.LinearFilter;
      this.bodyTex.wrapS = this.bodyTex.wrapT = THREE.ClampToEdgeWrapping;
      this.bodyTex.unpackAlignment = 1;
    }
    const buf = this.buf!;
    const body = this.bodyTex!.image.data as Uint8Array;
    for (let i = 0; i < labels.length; i++) body[i] = labels[i] >= BODY_SKIN ? 255 : 0;
    this.bodyTex!.needsUpdate = true;
    occlusionUniforms.uBodyMask.value = this.bodyTex;
    for (let i = 0; i < labels.length; i++) {
      const l = labels[i];
      buf[i * 2] = l === HAIR || l === FACE_SKIN ? 255 : 0;
      buf[i * 2 + 1] = l === BODY_SKIN ? 255 : 0;
    }
    // Hands/forearms in front of the body: their skin hides everything.
    for (const c of this.arms) {
      const ax = c.ax * width;
      const ay = c.ay * height;
      const bx = c.bx * width;
      const by = c.by * height;
      const r = c.r * width;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r));
      const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + r));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r));
      const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by) + r));
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = Math.max(1e-6, dx * dx + dy * dy);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = y * width + x;
          if (labels[i] !== BODY_SKIN) continue;
          const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len2));
          const ex = x - (ax + t * dx);
          const ey = y - (ay + t * dy);
          if (ex * ex + ey * ey <= r * r) buf[i * 2] = 255;
        }
      }
    }
    this.tex.needsUpdate = true;
    if (!this.seg || this.seg.labels.length !== labels.length) this.seg = { labels: new Uint8Array(labels.length), width, height };
    this.seg.labels.set(labels);
    this.segAt = nowMs;
    occlusionUniforms.uOccMask.value = this.tex;
    occlusionUniforms.uOccOn.value = 1;
  }

  /**
   * Recomputes how screen pixels map onto the camera image.
   * cover-fit: the source is drawn at (ox, oy) with size (dw, dh) in CSS px.
   */
  static setMapping(dpr: number, screenH: number, ox: number, oy: number, dw: number, dh: number, mirrored: boolean) {
    // css x = fragX / dpr ; css y = screenH - fragY / dpr
    let ax = 1 / (dpr * dw);
    let bx = -ox / dw;
    if (mirrored) {
      ax = -ax;
      bx = 1 - bx;
    }
    const ay = -1 / (dpr * dh);
    const by = (screenH - oy) / dh;
    occlusionUniforms.uOccMap.value.set(ax, bx, ay, by);
  }
}

function updatePersonMask(labels: Uint8Array, width: number, height: number, person?: Uint8Array) {
  const m = personMask;
  if (!m.data || m.data.length !== labels.length * 2) m.data = new Uint8Array(labels.length * 2);
  const out = m.data;
  const soft = person && person.length === labels.length;
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i];
    out[i * 2] = soft ? person[i] : l ? 255 : 0;
    out[i * 2 + 1] = l === BODY_SKIN || l === FACE_SKIN ? 255 : 0;
  }
  m.w = width;
  m.h = height;
  m.version++;
}
