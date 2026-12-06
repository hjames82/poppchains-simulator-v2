import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { setStudioEnvironment } from './necklace';
import { Occluder } from './occlusion';
import { Effects } from './background';

/**
 * Fixed-size Three.js stage for the try-on canvas (adapted from the first app's
 * full-window stage). The camera picture fills the canvas ("cover" fit, optionally
 * mirrored) and chains are drawn on top in a pixel-space orthographic scene, so
 * landmark coordinates map 1:1 to canvas pixels.
 */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5000, 5000);
  readonly accessories = new THREE.Group();
  private bg: THREE.Mesh<THREE.PlaneGeometry, THREE.Material>;
  private bgBasic: THREE.MeshBasicMaterial;
  /** Background scenes (replace the room behind people) and colour filters. */
  readonly effects: Effects;
  private texture: THREE.Texture | null = null;
  private source: HTMLVideoElement | HTMLCanvasElement | null = null;
  private lumCanvas = document.createElement('canvas');
  private lumAt = 0;
  private exposure = 1.05;
  private srcW = 16;
  private srcH = 9;
  mirror = true;
  W = 1;
  H = 1;
  private ox = 0;
  private oy = 0;
  private dw = 1;
  private dh = 1;

  constructor(readonly canvas: HTMLCanvasElement) {
    // preserveDrawingBuffer keeps frames readable for snaps and the monitor output stream.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
    this.scene.environment = env;
    setStudioEnvironment(env);
    this.scene.background = new THREE.Color('#050506');
    const key = new THREE.DirectionalLight('#ffffff', 1.6);
    key.position.set(-0.4, 0.8, 1);
    this.scene.add(key, new THREE.AmbientLight('#ffffff', 0.35));

    this.bgBasic = new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false, depthWrite: false, toneMapped: false });
    this.bg = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.bgBasic);
    this.effects = new Effects(this.renderer);
    this.bg.renderOrder = -1;
    this.bg.position.z = -4000;
    this.bg.visible = false;
    this.scene.add(this.bg, this.accessories);
  }

  setSize(width: number, height: number) {
    this.W = width;
    this.H = height;
    this.renderer.setSize(width, height, false);
    this.camera.left = -width / 2;
    this.camera.right = width / 2;
    this.camera.top = height / 2;
    this.camera.bottom = -height / 2;
    this.camera.updateProjectionMatrix();
    this.layout();
  }

  setSource(video: HTMLVideoElement | HTMLCanvasElement) {
    this.texture?.dispose();
    this.source = video;
    this.srcW = (video instanceof HTMLVideoElement ? video.videoWidth : video.width) || 16;
    this.srcH = (video instanceof HTMLVideoElement ? video.videoHeight : video.height) || 9;
    const tex = video instanceof HTMLVideoElement ? new THREE.VideoTexture(video) : new THREE.CanvasTexture(video);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.wrapS = THREE.RepeatWrapping;
    this.texture = tex;
    this.bgBasic.map = tex;
    this.bgBasic.needsUpdate = true;
    this.effects.setCamera(tex, this.srcW, this.srcH);
    this.bg.visible = true;
    this.setMirror(this.mirror);
  }

  setMirror(on: boolean) {
    this.mirror = on;
    if (this.texture) {
      this.texture.repeat.x = on ? -1 : 1;
      this.texture.offset.x = on ? 1 : 0;
    }
    this.layout();
  }

  /** Call when the camera picture changes size (e.g. a phone rotates). */
  updateSourceSize(width: number, height: number) {
    if (width === this.srcW && height === this.srcH) return;
    this.srcW = width;
    this.srcH = height;
    this.effects.setSize(width, height);
    this.layout();
  }

  private layout() {
    const s = Math.max(this.W / this.srcW, this.H / this.srcH);
    this.dw = this.srcW * s;
    this.dh = this.srcH * s;
    this.ox = (this.W - this.dw) / 2;
    this.oy = (this.H - this.dh) / 2;
    this.bg.scale.set(this.dw, this.dh, 1);
    this.bg.position.x = this.ox + this.dw / 2 - this.W / 2;
    this.bg.position.y = this.H / 2 - (this.oy + this.dh / 2);
    Occluder.setMapping(1, this.H, this.ox, this.oy, this.dw, this.dh, this.mirror);
  }

  /** Dims or brightens the jewelry to match the room (samples the picture twice a second). */
  matchLighting(t: number) {
    if (!this.source || t - this.lumAt < 0.5) return;
    this.lumAt = t;
    const c = this.lumCanvas;
    c.width = c.height = 16;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    try {
      ctx.drawImage(this.source, 0, 0, 16, 16);
      const d = ctx.getImageData(0, 0, 16, 16).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      const lum = sum / (d.length / 4) / 255;
      const target = Math.min(1.15, Math.max(0.5, 0.45 + lum * 0.95));
      this.exposure += (target - this.exposure) * 0.5;
      this.renderer.toneMappingExposure = this.exposure;
    } catch {
      /* frame not ready */
    }
  }

  /** Normalized source coordinates (0..1, unmirrored) → canvas pixels. */
  toScreen(nx: number, ny: number) {
    const x = this.mirror ? 1 - nx : nx;
    return { x: this.ox + x * this.dw, y: this.oy + ny * this.dh };
  }

  /** Normalized source coordinates → world pixels (origin at center, y up). */
  toWorld(nx: number, ny: number) {
    const s = this.toScreen(nx, ny);
    return { x: s.x - this.W / 2, y: this.H / 2 - s.y };
  }

  /** A canvas source has a new picture: upload it on the next render. */
  newFrame() {
    if (this.texture && this.source instanceof HTMLCanvasElement) this.texture.needsUpdate = true;
  }

  render() {
    if (this.texture && this.effects.active) {
      this.effects.prepare(this.mirror);
      this.bg.material = this.effects.material;
    } else {
      this.bg.material = this.bgBasic;
    }
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.texture?.dispose();
    this.renderer.dispose();
  }
}
