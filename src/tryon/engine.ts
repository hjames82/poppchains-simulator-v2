// Chain try-on: films people, tracks each body with MediaPipe, and draws the
// chosen Popp chain + pendant on every person's neck, live. The fitting, chain
// rendering and team models come from the first Popp Chains app.
import { loadCatalog, type Catalog, type LookItem } from './catalog';
import { config, fit } from './config';
import { NecklaceRig, loadFitModel, neckFrameFromLandmarks, type NeckFrame } from './necklace';
import { probeNeck, type NeckProbe } from './neckprobe';
import { Occluder } from './occlusion';
import { Matting } from './matting';
import { VisionSource } from './visionSource';
import { Stage } from './stage';
import { LM, PersonTracker, PoseDetector, type TrackedPerson } from './tracking';

interface Person {
  rig: NecklaceRig;
  neck: NeckProbe | null;
  neckAt: number;
  lastFrame: NeckFrame | null;
  lastFrameAt: number;
  look: string | null;
  /** Smoothed shoulder width (world px): how big the chain is drawn. */
  size: number;
}

const q = new URLSearchParams(location.search);
/** ?learned=1: use the photo-trained fit model (it reads the face, so it moves with the head). */
const USE_LEARNED = q.get('learned') === '1';
/** How much the head's sideways position pulls the chain (0 = shoulders only). */
const HEAD_PULL = Number(q.get('headPull') ?? 0.15);
/** ?oldFit=1: the first app's fitting (for comparison). */
const OLD_FIT = q.get('oldFit') === '1';
/** Width of the picture the trackers see (?trackWidth=0 = full camera size). */
const TRACK_WIDTH = Number(q.get('trackWidth') ?? 640);
/**
 * ?matting=1: scenes use the Robust Video Matting model instead of the basic
 * outline. Off by default: in Chrome it runs on one CPU thread only (about
 * 80-125 ms a frame; WebGPU took 1.7-2.7 s and threads never started), and it
 * dropped heads in group pictures.
 */
const MATTING = q.get('matting') === '1';

export interface TryOnOptions {
  width: number;
  height: number;
  /** A specific camera; otherwise the front (selfie) camera. */
  deviceId?: string;
  mirror: boolean;
  /** Make the picture the camera's shape instead of width x height. */
  matchCamera?: boolean;
}

/**
 * On a computer, the camera to use when none is chosen in Settings: the iPhone
 * (Continuity Camera, e.g. "PRO17 Camera") rather than the built-in or USB webcam.
 * ?camera=<part of a name> picks another. Phones use their own front camera.
 */
async function preferredCamera(): Promise<string | undefined> {
  if (/iPhone|iPad|Android/i.test(navigator.userAgent)) return undefined;
  const md = navigator.mediaDevices;
  if (!md?.enumerateDevices) return undefined;
  let cams = (await md.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  if (cams.length && !cams[0].label) {
    // Names are hidden until camera access is allowed once.
    const s = await md.getUserMedia({ video: true }).catch(() => null);
    s?.getTracks().forEach((t) => t.stop());
    cams = (await md.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  }
  const want = new URLSearchParams(location.search).get('camera');
  const match = want
    ? cams.find((c) => c.label.toLowerCase().includes(want.toLowerCase()))
    : (cams.find((c) => /pro17/i.test(c.label)) ??
      cams.find((c) => /iphone/i.test(c.label)) ??
      cams.find((c) => /camera$/i.test(c.label.trim()) && !/facetime|brio|logitech|desk view|obs|virtual/i.test(c.label)));
  return match?.deviceId;
}

let catalogPromise: Promise<Catalog> | null = null;
/** The product catalog (team looks), loaded once. */
export function getCatalog() {
  catalogPromise ??= Promise.all([loadCatalog(), loadFitModel()]).then(([c]) => c);
  return catalogPromise;
}

export class TryOn {
  private stage: Stage;
  private detector = new PoseDetector();
  private occluder = new Occluder();
  private tracker = new PersonTracker();
  private people = new Map<number, Person>();
  private video = document.createElement('video');
  private stream: MediaStream | null = null;
  private catalog: Catalog | null = null;
  private look: LookItem | null = null;
  private running = false;
  private lastVideoTime = -1;
  private lastT = 0;
  private segFrame = 0;
  private analysed = 0;
  private matting: Matting | null = null;
  private vision: VisionSource | null = null;
  private tracked: TrackedPerson[] = [];

  constructor(readonly canvas: HTMLCanvasElement) {
    this.stage = new Stage(canvas);
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('playsinline', '');
    this.tracker.minShoulder = config.minPersonSize;
  }

  async start(opts: TryOnOptions, onStatus: (s: string) => void = () => {}) {
    this.stage.setSize(opts.width, opts.height);
    this.stage.mirror = opts.mirror;
    onStatus('Starting camera…');
    const portrait = opts.height > opts.width;
    const testVideo = new URLSearchParams(location.search).get('testVideo');
    const phone = /iPhone|iPad|Android/i.test(navigator.userAgent);
    const wantsVision = !testVideo && !phone && q.get('vision') !== '0';
    if (!opts.deviceId && !testVideo && !wantsVision) opts = { ...opts, deviceId: await preferredCamera() };
    // Best picture the camera offers: the iPhone as a Mac camera gives up to
    // 1920x1440 (its full 4:3 view, more of the chest than 16:9) at 60 fps;
    // more frames per second = smoother, steadier tracking.
    const video: MediaTrackConstraints = {
      width: { ideal: portrait ? 1080 : 1920 },
      height: { ideal: portrait ? 1920 : phone ? 1080 : 1440 },
      frameRate: { ideal: phone ? 30 : 60 },
      ...(opts.deviceId ? { deviceId: { exact: opts.deviceId } } : { facingMode: 'user' }),
    };
    // On a computer, the Popp Vision helper (mac-helper/) gives the iPhone picture
    // with Apple Vision's person cut-out; without it, Chrome films directly.
    if (!testVideo && !phone && !opts.deviceId && q.get('vision') !== '0') {
      onStatus('Connecting to Popp Vision…');
      const vs = new VisionSource();
      if (await vs.connect()) this.vision = vs;
    }
    // ?testVideo=<url> plays a video file instead of the camera (for testing without people).
    if (this.vision) {
      this.stream = new MediaStream();
    } else if (testVideo) {
      this.stream = new MediaStream();
      this.video.loop = true;
      this.video.src = testVideo;
    } else {
      if (!opts.deviceId) opts = { ...opts, deviceId: await preferredCamera() };
      if (opts.deviceId) video.deviceId = { exact: opts.deviceId };
      this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
      this.video.srcObject = this.stream;
    }
    if (!this.vision) await this.video.play();
    // On a computer, draw the whole camera picture (the iPhone's is 4:3): cutting
    // it to 16:9 cut off people's necks and chests when the camera sat high.
    const vw = this.vision ? this.vision.canvas.width : this.video.videoWidth;
    const vh = this.vision ? this.vision.canvas.height : this.video.videoHeight;
    if (opts.matchCamera && vw && vh) {
      const long = Math.max(opts.width, opts.height);
      this.stage.setSize(vw >= vh ? long : Math.round((long * vw) / vh), vw >= vh ? Math.round((long * vh) / vw) : long);
    }
    this.stage.setSource(this.vision ? this.vision.canvas : this.video);
    this.catalog = await getCatalog();
    if (!this.detector.ready) await this.detector.init(onStatus);
    if (!this.occluder.ready) await this.occluder.init().catch((err) => console.warn('Segmentation unavailable', err));
    if (!this.stream) return; // stopped while loading
    this.running = true;
    if (testVideo || q.has('debug')) (window as unknown as { __tryOn: TryOn }).__tryOn = this;
    const recSecs = Number(q.get('record'));
    if (recSecs > 0) void this.record(recSecs, onStatus);
    this.lastT = performance.now() / 1000;
    requestAnimationFrame(() => this.loop());
  }

  /** Background scene behind people (null = the real room). */
  setScene(id: string | null) {
    this.stage.effects.setScene(id);
    if (id && !this.matting && MATTING) {
      const m = new Matting();
      this.matting = m;
      m.init().catch((err) => {
        console.warn('Video matting unavailable; scenes use the basic outline', err);
        this.matting = null;
      });
    }
    this.matting?.reset();
  }

  /** The scene choices with preview pictures. */
  sceneCards() {
    return this.stage.effects.cards().filter((c) => c.cls === 'scene');
  }

  /** The size the picture is drawn at (after start). */
  get size() {
    return { width: this.stage.W, height: this.stage.H };
  }

  /** Called with a coaching hint ('' = none) when it changes. */
  onHint: (text: string) => void = () => {};
  private hint = '';
  private hintNext = '';
  private hintSince = 0;
  /** "Step back" when faces are seen but no shoulders, held for a moment before showing. */
  private updateHint(t: number, poses: { x: number; y: number; visibility?: number }[][]) {
    let text = '';
    if (!this.tracked.length && poses.length) text = 'Step back so we can see your shoulders';
    else if (this.tracked.length) {
      const cut = this.tracked.every((p) => {
        const l = p.landmarks;
        return Math.max(l[LM.leftShoulder].y, l[LM.rightShoulder].y) > 0.97 || Math.min(l[LM.leftShoulder].v, l[LM.rightShoulder].v) < 0.3;
      });
      if (cut) text = 'Step back so we can see your shoulders';
    }
    if (text !== this.hintNext) (this.hintNext = text), (this.hintSince = t);
    if (this.hint !== this.hintNext && t - this.hintSince > (this.hintNext ? 1.2 : 0.5)) {
      this.hint = this.hintNext;
      this.onHint(this.hint);
    }
  }

  setMirror(on: boolean) {
    this.stage.setMirror(on);
  }

  /** Puts this team look (chain + pendant) on everyone in view. */
  setLook(lookId: string | null) {
    this.look = this.catalog?.looks.find((l) => l.id === lookId) ?? null;
    for (const p of this.people.values()) this.dress(p);
  }

  /**
   * ?record=<seconds>: after a 3 s countdown, records the chain fit every frame
   * and a small picture every 3rd frame, then sends it to the dev/preview server
   * (saved in ~/popp-chains-data/rec/) so the fit can be reviewed and measured.
   */
  private async record(secs: number, onStatus: (s: string) => void) {
    const banner = document.createElement('div');
    banner.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:99;background:#c00;color:#fff;font:700 18px system-ui;padding:8px 18px;border-radius:999px';
    document.body.appendChild(banner);
    for (let n = 3; n > 0; n--) {
      banner.textContent = `Recording test in ${n}… move around naturally`;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const frames: unknown[] = [];
    const pics: { t: number; jpg: string }[] = [];
    const small = document.createElement('canvas');
    small.width = 640;
    small.height = Math.round((640 * this.canvas.height) / this.canvas.width);
    const t0 = performance.now();
    let i = 0;
    let lastAnalysed = -1;
    await new Promise<void>((done) => {
      const tick = () => {
        const t = performance.now() - t0;
        banner.textContent = `● Recording test ${Math.ceil(secs - t / 1000)} s`;
        if (this.analysed !== lastAnalysed) {
          lastAnalysed = this.analysed;
          frames.push({
            t,
            people: [...this.people.entries()].map(([id, p]) => {
              const f = p.rig.shown;
              const tp = this.tracked.find((x) => x.id === id);
              return {
                id,
                size: p.size,
                f: f && { s: f.sizeRef, nx: f.neckTop.x, ny: f.neckTop.y, bx: f.bottom.x, by: f.bottom.y, mx: f.mid?.x, my: f.mid?.y },
                lm: tp?.landmarks.slice(0, 13).map((l) => [+l.x.toFixed(4), +l.y.toFixed(4), +l.v.toFixed(2)]),
              };
            }),
          });
          if (i++ % 3 === 0) {
            small.getContext('2d')!.drawImage(this.canvas, 0, 0, small.width, small.height);
            pics.push({ t, jpg: small.toDataURL('image/jpeg', 0.8) });
          }
        }
        if (t < secs * 1000 && this.running) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
    banner.textContent = 'Saving test recording…';
    const body = JSON.stringify({ camera: this.cameraInfo(), canvas: [this.canvas.width, this.canvas.height], secs, frames, pics, ua: navigator.userAgent });
    const ok = await fetch('/__rec', { method: 'POST', body }).then((r) => r.ok).catch(() => false);
    banner.textContent = ok ? 'Test recording saved ✓' : 'Could not save the test recording';
    setTimeout(() => banner.remove(), 3000);
    void onStatus;
  }

  /** Test hook: the camera's actual settings and analysed frames so far. */
  cameraInfo() {
    const t = this.stream?.getVideoTracks()[0];
    return { vision: this.vision && { fps: this.vision.fps, w: this.vision.canvas.width, h: this.vision.canvas.height }, settings: t?.getSettings(), label: t?.label, analysed: this.analysed, matting: this.matting && { state: this.matting.state, iso: crossOriginIsolated, backend: this.matting.backend, ms: this.matting.lastMs, runs: this.matting.runs, avgMs: this.matting.totalMs / Math.max(1, this.matting.runs) } };
  }

  /** Test hook: each person's chain as drawn this frame. */
  shownFrames() {
    return [...this.people.entries()].map(([id, p]) => ({ id, f: p.rig.shown }));
  }

  get peopleInView() {
    return this.tracked.length;
  }

  private dress(p: Person) {
    if (!this.catalog) return;
    const id = this.look?.id ?? null;
    if (p.look === id) return;
    p.look = id;
    const chain = this.look ? (this.catalog.chains.find((c) => c.id === this.look!.chain) ?? null) : null;
    const pendant = this.look?.pendant ? (this.catalog.pendants.find((x) => x.id === this.look!.pendant) ?? null) : null;
    void p.rig.set(chain, pendant);
  }

  private lengthIn() {
    if (!this.look || !this.catalog) return 20;
    const chain = this.catalog.chains.find((c) => c.id === this.look!.chain);
    return this.look.lengthIn ?? chain?.defaultLengthIn ?? 20;
  }

  private loop() {
    if (!this.running) return;
    const nowMs = performance.now();
    const t = nowMs / 1000;
    const dt = Math.min(0.1, t - this.lastT);
    this.lastT = t;

    const vis = this.vision;
    const v: HTMLVideoElement | HTMLCanvasElement = vis ? vis.canvas : this.video;
    const frameKey = vis ? vis.frameId : this.video.readyState >= 2 ? this.video.currentTime : this.lastVideoTime;
    if (frameKey !== this.lastVideoTime) {
      this.lastVideoTime = frameKey;
      const vw = vis ? vis.canvas.width : this.video.videoWidth;
      const vh = vis ? vis.canvas.height : this.video.videoHeight;
      if (vis) this.stage.newFrame();
      if (vw && vh) this.stage.updateSourceSize(vw, vh);
      this.analysed++;
      // Track on a small copy: the models work at 256 px anyway, and the
      // outline (segmentation) mask comes back at the input size, so a full
      // 1920x1440 camera picture made every frame several times slower.
      const src = TRACK_WIDTH > 0 && vw > TRACK_WIDTH ? this.shrink(v, vw, vh) : v;
      const poses = this.detector.detect(src, nowMs);
      // With a scene on, the video-matting model cuts people out (cleaner hair and edges).
      const sceneOn = this.stage.effects.scene !== null;
      if (sceneOn && this.matting?.ready) {
        const w = src === v ? vw : this.small.width;
        const h = src === v ? vh : this.small.height;
        this.matting.push(src, w, h);
      }
      const m = this.matting?.latest;
      // Apple Vision's cut-out (from the helper) is the best one available.
      const matte = vis?.mask ?? (sceneOn && m && nowMs - m.at < 300 ? m : null);
      if (this.occluder.ready && this.segFrame++ % config.segEvery === 0) this.occluder.update(src, nowMs, matte);
      this.tracked = this.tracker.update(poses, t, vw && vh ? vw / vh : 16 / 9).filter((p) => p.confirmed);
      this.updateHint(t, poses);
    }
    this.syncPeople();
    this.updateRigs(dt);
    this.stage.matchLighting(t);
    this.stage.render();
    requestAnimationFrame(() => this.loop());
  }

  private small = document.createElement('canvas');
  private shrink(v: HTMLVideoElement | HTMLCanvasElement, vw: number, vh: number) {
    const c = this.small;
    const w = TRACK_WIDTH;
    const h = Math.round((w * vh) / vw);
    if (c.width !== w || c.height !== h) (c.width = w), (c.height = h);
    c.getContext('2d')!.drawImage(v, 0, 0, w, h);
    return c;
  }

  private syncPeople() {
    const ids = new Set(this.tracked.map((p) => p.id));
    for (const [id, p] of this.people) {
      if (!ids.has(id)) {
        p.rig.dispose();
        this.people.delete(id);
      }
    }
    for (const tp of this.tracked) {
      if (this.people.has(tp.id)) continue;
      const rig = new NecklaceRig();
      this.stage.accessories.add(rig.group);
      const p: Person = { rig, neck: null, neckAt: 0, lastFrame: null, lastFrameAt: 0, look: null, size: 0 };
      this.people.set(tp.id, p);
      this.dress(p);
    }
  }

  private updateRigs(dt: number) {
    const W = this.stage.W;
    const H = this.stage.H;
    for (const tp of this.tracked) {
      const p = this.people.get(tp.id);
      if (!p) continue;
      const world = tp.landmarks.map((l) => {
        const s = this.stage.toScreen(l.x, l.y);
        return { x: s.x - W / 2, y: H / 2 - s.y, v: l.v };
      });
      this.measureNeck(p, tp);
      const measured = p.neck ? { a: this.stage.toWorld(p.neck.left.x, p.neck.left.y), b: this.stage.toWorld(p.neck.right.x, p.neck.right.y) } : null;
      // Someone whose face or shoulders are out of the picture gets no chain
      // (guessing made it float); once showing, it stays until clearly past the edge.
      const m = p.lastFrame ? -0.03 : 0.01;
      const inside = (x: number, y: number) => x > m && x < 1 - m && y > m && y < 1 - m;
      const l = tp.landmarks;
      const inView =
        inside(l[LM.nose].x, l[LM.nose].y) &&
        inside((l[LM.leftShoulder].x + l[LM.rightShoulder].x) / 2, (l[LM.leftShoulder].y + l[LM.rightShoulder].y) / 2);
      this.updateSize(p, world, dt);
      let frame = inView
        ? neckFrameFromLandmarks(world, this.lengthIn(), measured, null, OLD_FIT ? {} : { bodySize: p.size, headPull: HEAD_PULL, learned: USE_LEARNED })
        : null;
      const now = performance.now() / 1000;
      if (frame) (p.lastFrame = frame), (p.lastFrameAt = now);
      else if (inView && p.lastFrame && now - p.lastFrameAt < 0.6) frame = p.lastFrame;
      else p.lastFrame = null;
      p.rig.update(frame, dt, null);
    }
  }

  /**
   * The person's size comes from the shoulders, not the head, and changes slowly:
   * nodding, tilting or turning the head must not resize the chain. When the
   * shoulders can't be trusted (cut off, or the body turned so they look narrow)
   * the last good size is kept.
   */
  private updateSize(p: Person, w: { x: number; y: number; v: number }[], dt: number) {
    const ls = w[LM.leftShoulder];
    const rs = w[LM.rightShoulder];
    const nose = w[LM.nose];
    const shoulder = Math.hypot(ls.x - rs.x, ls.y - rs.y);
    const W = this.stage.W / 2;
    const H = this.stage.H / 2;
    const onScreen = (pt: { x: number; y: number }) => Math.abs(pt.x) < W * 0.98 && Math.abs(pt.y) < H * 0.98;
    const good = ls.v > 0.6 && rs.v > 0.6 && onScreen(ls) && onScreen(rs);
    const midX = (ls.x + rs.x) / 2;
    const midY = (ls.y + rs.y) / 2;
    const headDist = Math.hypot(nose.x - midX, nose.y - midY);
    // Facing the camera the shoulders are much wider than the nose is high above
    // them; turned sideways they look narrow, so don't shrink the chain then.
    const turned = shoulder < headDist * 1.25;
    if (!p.size) {
      p.size = good && !turned ? shoulder : Math.max(shoulder, headDist * 1.6);
      return;
    }
    if (!good || turned) return;
    // Grows quickly (someone stepping closer), shrinks slowly.
    const tau = shoulder > p.size ? 0.5 : 1.2;
    p.size += (shoulder - p.size) * (1 - Math.exp(-Math.min(dt, 0.1) / tau));
  }

  /** Neck width from the segmentation (where neck skin meets the collar), smoothed. */
  private measureNeck(p: Person, tp: TrackedPerson) {
    const seg = this.occluder.seg;
    const now = performance.now();
    if (seg && now - this.occluder.segAt < 500) {
      const m = probeNeck(seg, tp.landmarks);
      if (m) {
        if (!p.neck) p.neck = m;
        else
          for (const key of ['left', 'right'] as const) {
            p.neck[key].x += (m[key].x - p.neck[key].x) * 0.3;
            p.neck[key].y += (m[key].y - p.neck[key].y) * 0.3;
          }
        p.neckAt = now;
      }
    }
    if (p.neck && now - p.neckAt > 700) p.neck = null;
  }

  stop() {
    this.running = false;
    for (const p of this.people.values()) p.rig.dispose();
    this.people.clear();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.vision?.close();
    this.vision = null;
    this.stream = null;
    this.video.srcObject = null;
    this.video.removeAttribute('src');
  }
}

