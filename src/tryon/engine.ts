// Chain try-on: films people, tracks each body with MediaPipe, and draws the
// chosen Popp chain + pendant on every person's neck, live. The fitting, chain
// rendering and team models come from the first Popp Chains app.
import { loadCatalog, type Catalog, type LookItem } from './catalog';
import { config, fit } from './config';
import { NecklaceRig, loadFitModel, neckFrameFromLandmarks, type NeckFrame } from './necklace';
import { probeNeck, type NeckProbe } from './neckprobe';
import { Occluder } from './occlusion';
import { Stage } from './stage';
import { LM, PersonTracker, PoseDetector, type TrackedPerson } from './tracking';

interface Person {
  rig: NecklaceRig;
  neck: NeckProbe | null;
  neckAt: number;
  lastFrame: NeckFrame | null;
  lastFrameAt: number;
  look: string | null;
}

export interface TryOnOptions {
  width: number;
  height: number;
  /** A specific camera; otherwise the front (selfie) camera. */
  deviceId?: string;
  mirror: boolean;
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
    const video: MediaTrackConstraints = {
      width: { ideal: portrait ? 1080 : 1920 },
      height: { ideal: portrait ? 1920 : 1080 },
      ...(opts.deviceId ? { deviceId: { exact: opts.deviceId } } : { facingMode: 'user' }),
    };
    // ?testVideo=<url> plays a video file instead of the camera (for testing without people).
    const testVideo = new URLSearchParams(location.search).get('testVideo');
    if (testVideo) {
      this.stream = new MediaStream();
      this.video.loop = true;
      this.video.src = testVideo;
    } else {
      this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
      this.video.srcObject = this.stream;
    }
    await this.video.play();
    this.stage.setSource(this.video);
    this.catalog = await getCatalog();
    if (!this.detector.ready) await this.detector.init(onStatus);
    if (!this.occluder.ready) await this.occluder.init().catch((err) => console.warn('Segmentation unavailable', err));
    if (!this.stream) return; // stopped while loading
    this.running = true;
    this.lastT = performance.now() / 1000;
    requestAnimationFrame(() => this.loop());
  }

  setMirror(on: boolean) {
    this.stage.setMirror(on);
  }

  /** Puts this team look (chain + pendant) on everyone in view. */
  setLook(lookId: string | null) {
    this.look = this.catalog?.looks.find((l) => l.id === lookId) ?? null;
    for (const p of this.people.values()) this.dress(p);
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

    const v = this.video;
    if (v.readyState >= 2 && v.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = v.currentTime;
      const vw = v.videoWidth;
      const vh = v.videoHeight;
      if (vw && vh) this.stage.updateSourceSize(vw, vh);
      const poses = this.detector.detect(v, nowMs);
      if (this.occluder.ready && this.segFrame++ % config.segEvery === 0) this.occluder.update(v, nowMs);
      this.tracked = this.tracker.update(poses, t, vw && vh ? vw / vh : 16 / 9).filter((p) => p.confirmed);
    }
    this.syncPeople();
    this.updateRigs(dt);
    this.stage.matchLighting(t);
    this.stage.render();
    requestAnimationFrame(() => this.loop());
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
      const p: Person = { rig, neck: null, neckAt: 0, lastFrame: null, lastFrameAt: 0, look: null };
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
      let frame = inView ? neckFrameFromLandmarks(world, this.lengthIn(), measured, null) : null;
      const now = performance.now() / 1000;
      if (frame) (p.lastFrame = frame), (p.lastFrameAt = now);
      else if (inView && p.lastFrame && now - p.lastFrameAt < 0.6) frame = p.lastFrame;
      else p.lastFrame = null;
      p.rig.update(frame, dt, null);
    }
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
    this.stream = null;
    this.video.srcObject = null;
    this.video.removeAttribute('src');
  }
}

