import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { config } from './config';
import { OneEuro } from './oneEuro';

/** MediaPipe pose landmark indices used by the simulator. */
export const LM = {
  nose: 0,
  leftEyeOuter: 3,
  rightEyeOuter: 6,
  leftEar: 7,
  rightEar: 8,
  mouthLeft: 9,
  mouthRight: 10,
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftHip: 23,
  rightHip: 24,
} as const;

export interface Landmark {
  x: number;
  y: number;
  v: number;
}

/** Thin wrapper around MediaPipe's multi-person pose landmarker. */
export class PoseDetector {
  private landmarker: PoseLandmarker | null = null;
  private lastTs = -1;

  get ready() {
    return !!this.landmarker;
  }

  async init(onStatus: (s: string) => void) {
    onStatus('Loading body tracking…');
    const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe/wasm`);
    const options = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}mediapipe/pose_landmarker_${config.model}.task`, delegate },
      runningMode: 'VIDEO' as const,
      numPoses: config.maxPeople,
      // Stricter than MediaPipe's defaults (0.5) to avoid mistaking objects for people.
      minPoseDetectionConfidence: 0.6,
      minPosePresenceConfidence: 0.6,
      minTrackingConfidence: 0.5,
    });
    try {
      this.landmarker = await PoseLandmarker.createFromOptions(fileset, options('GPU'));
    } catch (err) {
      console.warn('GPU pose delegate unavailable, falling back to CPU', err);
      this.landmarker = await PoseLandmarker.createFromOptions(fileset, options('CPU'));
    }
  }

  detect(source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement, nowMs: number): NormalizedLandmark[][] {
    if (!this.landmarker) return [];
    const ts = Math.max(nowMs, this.lastTs + 1); // timestamps must strictly increase
    this.lastTs = ts;
    let out: NormalizedLandmark[][] = [];
    this.landmarker.detectForVideo(source, ts, (r) => {
      out = r.landmarks.map((pose) => pose.map((p) => ({ ...p })));
    });
    return out;
  }
}

type RawPose = { x: number; y: number; visibility?: number }[];

/**
 * Rejects detections that aren't a real person facing the kiosk: animals,
 * mannequins, chairs, coats on hangers, people far in the background, etc.
 * MediaPipe is trained only on humans, but it can still fire on human-like
 * shapes; these checks require a visible face and human proportions.
 * `aspect` is the source width / height, so distances are measured fairly.
 */
export function isPlausiblePerson(p: RawPose, aspect: number, minShoulder: number): boolean {
  return whyNotPerson(p, aspect, minShoulder) === '';
}

/** Why a detection isn't treated as a person ('' = it is). */
export function whyNotPerson(p: RawPose, aspect: number, minShoulder: number): string {
  const vis = (i: number) => p[i]?.visibility ?? 1;
  const pt = (i: number) => ({ x: p[i].x * aspect, y: p[i].y });
  const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

  // Face and both shoulders must be clearly visible.
  if (vis(LM.leftShoulder) < 0.5 || vis(LM.rightShoulder) < 0.5 || vis(LM.nose) < 0.5) return 'visibility';
  if (Math.max(vis(1), vis(2), vis(3), vis(4), vis(5), vis(6)) < 0.5) return 'eyes'; // at least one eye

  const ls = pt(LM.leftShoulder);
  const rs = pt(LM.rightShoulder);
  const nose = pt(LM.nose);
  const sw = dist(ls, rs);
  // Too small = too far away to style (or a picture in the background).
  if (sw < minShoulder) return 'small';

  const mid = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
  // Head above the shoulders, at a human distance from them.
  if (nose.y > mid.y - 0.1 * sw) return 'head-low';
  const nd = dist(nose, mid);
  if (nd < 0.25 * sw || nd > 4 * sw) return 'proportions';
  // The face sits over the shoulders, not beside them (rejects hybrids of two people).
  if (Math.abs(nose.x - mid.x) > 0.6 * sw) return 'off-centre';

  // Eyes close together relative to the shoulders (an animal's or object's proportions differ).
  const eyeL = pt(2);
  const eyeR = pt(5);
  if (vis(2) > 0.5 && vis(5) > 0.5 && dist(eyeL, eyeR) > 0.6 * sw) return 'eye-spacing';
  return '';
}

/** A tracked person with a stable id and smoothed, normalized landmarks. */
export interface TrackedPerson {
  id: number;
  /** Smoothed landmarks in normalized *source* coordinates (0..1, unmirrored). */
  landmarks: Landmark[];
  firstSeen: number;
  lastSeen: number;
  /** Seconds this track has been continuously visible. */
  age: number;
  /** True while the person is missing but still inside the grace period. */
  stale: boolean;
  /** True once the person has been seen steadily long enough to be real (not a one-off false detection). */
  confirmed: boolean;
}

interface Track extends TrackedPerson {
  filters: OneEuro[];
}

/** ?adaptHold=0: fixed seconds caps for group-search results (old behaviour). */
const ADAPT_HOLD = typeof location === 'undefined' || new URLSearchParams(location.search).get('adaptHold') !== '0';

const anchorOf = (lms: { x: number; y: number }[]) => {
  const l = lms[LM.leftShoulder];
  const r = lms[LM.rightShoulder];
  const n = lms[LM.nose];
  return { x: (l.x + r.x + n.x) / 3, y: (l.y + r.y + n.y) / 3, size: Math.hypot(l.x - r.x, l.y - r.y) };
};

/**
 * Gives each person a stable id across frames by matching detections to the
 * previous frame's people (MediaPipe returns poses in no particular order).
 * Ids are small numbers (1, 2, 3…) so they can be shown on screen.
 */
export class PersonTracker {
  private tracks: Track[] = [];
  /** How long a person may disappear (e.g. blocked by someone) before being forgotten. */
  graceSeconds = 1.5;
  /** How long someone must be seen steadily before they're treated as a real person. */
  confirmSeconds = 0.4;
  /** Smallest shoulder width to track, as a fraction of the picture height. */
  minShoulder = 0.06;
  /**
   * Smoothing (One Euro): minCutoff steadies a still person, beta keeps up
   * with movement. A higher beta follows quick moves without trailing.
   */
  smoothMin = 1.2;
  smoothBeta = 3;
  /** Detections dropped in the last update, by reason (debugging). */
  rejected: Record<string, number> = {};
  /** Running totals of rejections by reason, and of all detections (for the staff panel). */
  rejectedTotal: Record<string, number> = {};
  seenTotal = 0;

  /** `aspect` is the camera picture's width / height. */
  update(poses: RawPose[], tSeconds: number, aspect = 16 / 9): TrackedPerson[] {
    this.rejected = {};
    const dets = poses
      .filter((p) => {
        const why = p.length >= 25 ? whyNotPerson(p, aspect, this.minShoulder) : 'short';
        this.seenTotal++;
        if (why) {
          this.rejected[why] = (this.rejected[why] ?? 0) + 1;
          this.rejectedTotal[why] = (this.rejectedTotal[why] ?? 0) + 1;
          (window as unknown as { __poppRejected: unknown }).__poppRejected = { why, pose: [0, 2, 5, 11, 12].map((i) => [+p[i].x.toFixed(3), +p[i].y.toFixed(3), +(p[i].visibility ?? 1).toFixed(2)]) };
        }
        return !why;
      })
      .map((p) => ({ pose: p, anchor: anchorOf(p) }));

    // Greedy nearest matching between existing tracks and new detections.
    const pairs: { t: number; d: number; dist: number }[] = [];
    this.tracks.forEach((track, ti) => {
      const a = anchorOf(track.landmarks);
      dets.forEach((det, di) => {
        const dist = Math.hypot(a.x - det.anchor.x, a.y - det.anchor.y);
        const limit = Math.max(0.12, a.size * 1.2);
        if (dist < limit) pairs.push({ t: ti, d: di, dist });
      });
    });
    pairs.sort((a, b) => a.dist - b.dist);
    const usedT = new Set<number>();
    const usedD = new Set<number>();
    for (const p of pairs) {
      if (usedT.has(p.t) || usedD.has(p.d)) continue;
      usedT.add(p.t);
      usedD.add(p.d);
      this.apply(this.tracks[p.t], dets[p.d].pose, tSeconds);
    }

    dets.forEach((det, di) => {
      if (usedD.has(di)) return;
      const track: Track = {
        id: this.nextId(),
        landmarks: [],
        firstSeen: tSeconds,
        lastSeen: tSeconds,
        age: 0,
        stale: false,
        confirmed: false,
        filters: Array.from({ length: det.pose.length * 2 }, () => new OneEuro(this.smoothMin, this.smoothBeta)),
      };
      this.apply(track, det.pose, tSeconds);
      this.tracks.push(track);
      usedT.add(this.tracks.length - 1);
    });

    this.tracks = this.tracks.filter((t) => tSeconds - t.lastSeen <= this.graceSeconds);
    this.removeDuplicates(aspect);
    this.tracks.forEach((t) => {
      t.stale = t.lastSeen < tSeconds;
      if (t.stale) t.firstSeen = Math.max(t.firstSeen, t.lastSeen); // restart age after reappearing
      t.age = t.lastSeen - t.firstSeen;
      if (t.age >= this.confirmSeconds) t.confirmed = true;
    });
    // Present people in id order for consistent ordering.
    return [...this.tracks].sort((a, b) => a.id - b.id);
  }

  /**
   * Two tracks on one person (e.g. a real pose plus a "hybrid" sharing the
   * same face): keep the more believable, older one.
   */
  private removeDuplicates(aspect: number) {
    const drop = new Set<Track>();
    for (let i = 0; i < this.tracks.length; i++) {
      for (let j = i + 1; j < this.tracks.length; j++) {
        const a = this.tracks[i];
        const b = this.tracks[j];
        if (drop.has(a) || drop.has(b)) continue;
        const pa = a.landmarks as unknown as Pose;
        const pb = b.landmarks as unknown as Pose;
        const sw = Math.max(0.02, Math.min(shoulderWidthH(pa, aspect), shoulderWidthH(pb, aspect)));
        const dn = Math.hypot((pa[LM.nose].x - pb[LM.nose].x) * aspect, pa[LM.nose].y - pb[LM.nose].y);
        const ca = shoulderCentre(pa);
        const cb = shoulderCentre(pb);
        const dc = Math.hypot((ca.x - cb.x) * aspect, ca.y - cb.y);
        if (dn > 0.35 * sw && dc > 0.35 * sw) continue;
        // Prefer the better-centred pose; a fresh one beats one that went missing.
        const score = (t: Track) => poseScore(t.landmarks.map((l) => ({ x: l.x, y: l.y, visibility: l.v })), aspect) + (t.lastSeen < Math.max(a.lastSeen, b.lastSeen) ? 0.5 : 0) - (t.confirmed ? 0.2 : 0);
        drop.add(score(a) <= score(b) ? b : a);
      }
    }
    if (drop.size) this.tracks = this.tracks.filter((t) => !drop.has(t));
  }

  private apply(track: Track, pose: { x: number; y: number; visibility?: number }[], t: number) {
    track.landmarks = pose.map((p, i) => ({
      x: track.filters[i * 2].filter(p.x, t),
      y: track.filters[i * 2 + 1].filter(p.y, t),
      v: p.visibility ?? 1,
    }));
    track.lastSeen = t;
  }

  private nextId() {
    const used = new Set(this.tracks.map((t) => t.id));
    let id = 1;
    while (used.has(id)) id++;
    return id;
  }
}

// ------------------------------------------------------------------ groups

export type Rect = { x: number; y: number; w: number; h: number };
export type Pose = { x: number; y: number; z?: number; visibility?: number }[];

const shoulderCentre = (p: Pose) => ({
  x: (p[LM.leftShoulder].x + p[LM.rightShoulder].x) / 2,
  y: (p[LM.leftShoulder].y + p[LM.rightShoulder].y) / 2,
  sw: Math.hypot(p[LM.leftShoulder].x - p[LM.rightShoulder].x, p[LM.leftShoulder].y - p[LM.rightShoulder].y),
});

/**
 * The iPhone's people plus anyone only the Mac's own (stronger, group-aware)
 * search found in the same picture. The phone's version wins where both see
 * someone: it carries the LiDAR depth.
 */
export function mergePeople(phone: Pose[], mac: Pose[], aspect: number): Pose[] {
  // The Mac's look is up to a few frames older, so allow for some movement:
  // two different people's shoulder centres are at least about a shoulder width apart.
  const near = (a: Pose, b: Pose) => {
    const ca = shoulderCentre(a);
    const cb = shoulderCentre(b);
    const sw = Math.max(shoulderWidthH(a, aspect), shoulderWidthH(b, aspect), 0.02);
    const dc = Math.hypot((ca.x - cb.x) * aspect, ca.y - cb.y);
    const dn = Math.hypot((a[LM.nose].x - b[LM.nose].x) * aspect, a[LM.nose].y - b[LM.nose].y);
    return dc < 0.8 * sw || dn < 0.6 * sw;
  };
  const out = [...phone];
  for (const m of mac) if (m.length >= 25 && !out.some((p) => p.length >= 25 && near(p, m))) out.push(m);
  return out;
}

/** Shoulder width in picture heights. */
function shoulderWidthH(p: Pose, aspect: number) {
  return Math.hypot((p[LM.leftShoulder].x - p[LM.rightShoulder].x) * aspect, p[LM.leftShoulder].y - p[LM.rightShoulder].y);
}

/** Same person? Shoulder centres closer than half a shoulder width (in picture-height units). */
export function samePerson(a: Pose, b: Pose, aspect: number) {
  const ca = shoulderCentre(a);
  const cb = shoulderCentre(b);
  const d = Math.hypot((ca.x - cb.x) * aspect, ca.y - cb.y);
  const sw = Math.max(Math.hypot((a[LM.leftShoulder].x - a[LM.rightShoulder].x) * aspect, a[LM.leftShoulder].y - a[LM.rightShoulder].y), 0.02);
  // Also compare noses: two people can stand shoulder to shoulder.
  const dn = Math.hypot((a[LM.nose].x - b[LM.nose].x) * aspect, a[LM.nose].y - b[LM.nose].y);
  // A face belongs to one person only (crops of two people can produce a
  // hybrid: one person's face on shoulders spanning both).
  return (d < 0.5 * sw && dn < 0.6 * sw) || dn < 0.25 * sw;
}

/** How believable a pose is: lower = nose centred over the shoulders, shoulders level. */
function poseScore(p: Pose, aspect: number) {
  const ls = p[LM.leftShoulder];
  const rs = p[LM.rightShoulder];
  const sw = Math.max(0.01, Math.hypot((ls.x - rs.x) * aspect, ls.y - rs.y));
  const off = Math.abs((p[LM.nose].x - (ls.x + rs.x) / 2) * aspect) / sw;
  const tilt = Math.abs(ls.y - rs.y) / sw;
  const vis = ((ls.visibility ?? 1) + (rs.visibility ?? 1)) / 2;
  return off + tilt * 0.5 - vis * 0.3;
}

export interface GroupJob {
  kind: 'f' | 's';
  key: string;
  rect: Rect;
  /** Follow jobs: the person's last known landmarks. */
  person?: { x: number; y: number }[];
}

interface RegionResult {
  key: string;
  poses: Pose[];
  at: number;
  frame: number;
}

/**
 * Finds people MediaPipe's whole-picture pass misses in groups. MediaPipe's
 * pose detector looks at a small, downscaled copy of the picture and often
 * stops after one or two people. This runs the same model on zoomed-in parts
 * of the picture, a bounded number per frame:
 *  - "follow" crops around people seen before but missed by the main pass, so
 *    they stay tracked every frame or two;
 *  - "search" strips that sweep across the picture to discover new people.
 * Results are mapped back to whole-picture coordinates and merged with the
 * main pass (duplicates removed), then fed to the PersonTracker.
 */
export class GroupFinder {
  private landmarker: PoseLandmarker | null = null;
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d', { willReadFrequently: false })!;
  private cache = new Map<string, RegionResult>();
  private searchIndex = 0;
  private frame = 0;
  private followTurn = 0;
  /** For the sweep / debug overlay. */
  stats = { runs: 0, found: 0, followHits: 0, followMisses: 0 };
  private aspect = 16 / 9;
  /** Extra model runs allowed per frame. */
  budget = 2;
  /** Run a search strip every Nth frame. */
  searchEvery = 2;
  /** How long found poses are reused while waiting for the region's next turn (s). */
  followHold = 0.4;
  searchHold = 4;
  /** Seconds between search turns (smoothed): on a slow computer a turn can take seconds. */
  private turnSec = 0;
  private lastPlanAt = -1;

  get ready() {
    return !!this.landmarker;
  }

  async init() {
    const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe/wasm`);
    const options = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}mediapipe/pose_landmarker_${config.groupModel}.task`, delegate },
      runningMode: 'IMAGE' as const,
      numPoses: 3,
      minPoseDetectionConfidence: 0.6,
      minPosePresenceConfidence: 0.6,
    });
    try {
      this.landmarker = await PoseLandmarker.createFromOptions(fileset, options('GPU'));
    } catch {
      this.landmarker = await PoseLandmarker.createFromOptions(fileset, options('CPU'));
    }
  }

  /** Overlapping vertical strips (full height) that together cover the picture. */
  private searchRegions(aspect: number): Rect[] {
    // Strips roughly square-ish to portrait: 0.4 of a 16:9 picture's width.
    const n = aspect > 1.2 ? 4 : 2;
    const w = aspect > 1.2 ? 0.4 : 0.6;
    const regions: Rect[] = [];
    for (let i = 0; i < n; i++) regions.push({ x: ((1 - w) * i) / (n - 1), y: 0, w, h: 1 });
    // Also the halves top/bottom for stacked grids and close groups.
    regions.push({ x: 0, y: 0, w: 1, h: 0.6 }, { x: 0, y: 0.4, w: 1, h: 0.6 });
    // And smaller tiles (3 × 2, overlapping) for people further away.
    if (aspect > 1.2) for (const y of [0, 0.4]) for (const x of [0, 0.3, 0.6]) regions.push({ x, y, w: 0.4, h: 0.6 });
    // Interleave big and small regions so every part of the picture is checked early.
    const big = regions.filter((r) => r.w * r.h > 0.3);
    const small = regions.filter((r) => r.w * r.h <= 0.3);
    const mixed: Rect[] = [];
    for (let i = 0; i < Math.max(big.length, small.length); i++) {
      if (big[i]) mixed.push(big[i]);
      if (small[i]) mixed.push(small[i]);
    }
    return mixed;
  }

  /** A square-ish crop around a person (head to chest), in normalized coords. */
  private followRegion(p: { x: number; y: number }[], aspect: number): Rect {
    const ls = p[LM.leftShoulder];
    const rs = p[LM.rightShoulder];
    const n = p[LM.nose];
    const swH = Math.hypot((ls.x - rs.x) * aspect, ls.y - rs.y); // in picture heights
    const size = Math.min(1, Math.max(0.25, swH * 3.2)); // height of the crop
    const cx = (ls.x + rs.x + n.x) / 3;
    const cy = ((ls.y + rs.y) / 2 + n.y) / 2 + size * 0.1;
    const w = Math.min(1, size / aspect);
    const h = size;
    return { x: Math.min(1 - w, Math.max(0, cx - w / 2)), y: Math.min(1 - h, Math.max(0, cy - h / 2)), w, h };
  }

  /** Pixel crop for a region, at most 768 px on the long side (model input). */
  static cropSize(r: Rect, srcW: number, srcH: number) {
    const pw = r.w * srcW;
    const ph = r.h * srcH;
    const scale = Math.min(1, 768 / Math.max(pw, ph));
    return { sx: r.x * srcW, sy: r.y * srcH, sw: pw, sh: ph, w: Math.max(16, Math.round(pw * scale)), h: Math.max(16, Math.round(ph * scale)) };
  }

  /** Runs the model on one region here, on this thread (fallback when workers aren't available). */
  private run(source: CanvasImageSource, srcW: number, srcH: number, r: Rect): Pose[] {
    if (!this.landmarker) return [];
    const c = GroupFinder.cropSize(r, srcW, srcH);
    if (this.canvas.width !== c.w || this.canvas.height !== c.h) {
      this.canvas.width = c.w;
      this.canvas.height = c.h;
    }
    this.ctx.drawImage(source, c.sx, c.sy, c.sw, c.sh, 0, 0, c.w, c.h);
    try {
      return this.fromCrop(r, this.landmarker.detect(this.canvas).landmarks);
    } catch (err) {
      console.warn('group finder', err);
      return [];
    }
  }

  /** Maps poses found in a crop back to the whole picture and drops cut-off people. */
  private fromCrop(r: Rect, found: Pose[]): Pose[] {
    const out = found.map((pose) => pose.map((l) => ({ x: r.x + l.x * r.w, y: r.y + l.y * r.h, z: l.z, visibility: l.visibility })));
    // Ignore people cut off at a crop edge that isn't the picture's edge (another
    // crop sees them whole): their face and shoulders must be inside the crop.
    const mx = 0.02 * r.w;
    const my = 0.02 * r.h;
    const inside = (l: { x: number; y: number }) =>
      (r.x <= 0 || l.x > r.x + mx) && (r.x + r.w >= 1 || l.x < r.x + r.w - mx) && (r.y <= 0 || l.y > r.y + my) && (r.y + r.h >= 1 || l.y < r.y + r.h - my);
    this.stats.runs++;
    const kept = out.filter((pose) => [LM.nose, LM.leftShoulder, LM.rightShoulder].every((i) => inside(pose[i])));
    this.stats.found += kept.length;
    return kept;
  }

  /**
   * Decides which regions to check for this frame. `main`: poses from the
   * whole-picture pass. `people`: everyone being tracked.
   */
  plan(aspect: number, main: Pose[], people: { id: number; landmarks: { x: number; y: number }[] }[], tSec: number): GroupJob[] {
    this.frame++;
    this.aspect = aspect;
    if (this.lastPlanAt >= 0 && tSec > this.lastPlanAt) this.turnSec += (Math.min(5, tSec - this.lastPlanAt) - this.turnSec) * 0.2;
    this.lastPlanAt = tSec;
    // The search gets a slot every few frames even when many people need following.
    const searchNow = this.frame % this.searchEvery === 0;
    const followSlots = Math.max(1, this.budget - (searchNow ? 1 : 0));
    const jobs: GroupJob[] = [];

    // 1. Follow people the main pass missed this frame (round robin).
    const missed = people.filter((k) => !main.some((m) => samePerson(m, k.landmarks as Pose, aspect)));
    // People the main pass sees again don't need a follower.
    for (const p of people) if (!missed.includes(p)) this.cache.delete(`f:${p.id}`);
    for (let i = 0; i < missed.length && i < followSlots; i++) {
      const person = missed[(this.followTurn + i) % missed.length];
      jobs.push({ kind: 'f', key: `f:${person.id}`, rect: this.followRegion(person.landmarks, aspect), person: person.landmarks.map((l) => ({ x: l.x, y: l.y })) });
    }
    this.followTurn += followSlots;

    // 2. Sweep a search region every few frames.
    if (searchNow) {
      const regions = this.searchRegions(aspect);
      const i = this.searchIndex++ % regions.length;
      jobs.push({ kind: 's', key: `s:${i}`, rect: regions[i] });
    }

    // Forget old results: search regions are kept for one full sweep of the
    // picture, followers for a few turns (both also capped in seconds).
    const sweepFrames = this.searchRegions(aspect).length * this.searchEvery + 4;
    const followFrames = Math.ceil(Math.max(1, missed.length) / followSlots) * 2 + 4;
    for (const [k, v] of this.cache) {
      const age = this.frame - v.frame;
      // The seconds caps stretch when turns are slow, so results outlive the wait for their next turn.
      const followHold = ADAPT_HOLD ? Math.max(this.followHold, followFrames * this.turnSec * 1.2) : this.followHold;
      const searchHold = ADAPT_HOLD ? Math.max(this.searchHold, sweepFrames * this.turnSec * 1.2) : this.searchHold;
      const stale = v.key === 'f' ? age > followFrames || tSec - v.at > followHold : age > sweepFrames || tSec - v.at > searchHold;
      if (stale || tSec < v.at) this.cache.delete(k);
    }
    return jobs;
  }

  /** Stores what the model found in a planned region (`found` in crop coordinates). */
  accept(job: GroupJob, found: Pose[], tSec: number) {
    const aspect = this.aspect;
    let poses = this.fromCrop(job.rect, found);
    if (job.kind === 'f' && job.person) {
      const k = job.person;
      poses = poses.filter((p) => samePerson(p, k as Pose, aspect) || isNear(p, k, aspect));
      // The closest pose found is them.
      poses.sort((a, b) => dist2(a, k, aspect) - dist2(b, k, aspect));
      if (!poses.length) {
        this.stats.followMisses++; // keep the last result until it expires
        return;
      }
      this.stats.followHits++;
      poses = poses.slice(0, 1);
    }
    this.cache.set(job.key, { key: job.kind, poses, at: tSec, frame: this.frame });
  }

  /** Main-pass poses plus everyone found in crops, without duplicates. */
  merge(main: Pose[]): Pose[] {
    const aspect = this.aspect;
    // Duplicates keep the more believable pose (main-pass poses get a small advantage).
    const out: { pose: Pose; score: number }[] = main.map((pose) => ({ pose, score: poseScore(pose, aspect) - 0.15 }));
    const extra = [...this.cache.values()].sort((a, b) => b.at - a.at || (a.key === 'f' ? -1 : 1));
    for (const res of extra) {
      for (const pose of res.poses) {
        const score = poseScore(pose, aspect);
        const dup = out.find((o) => samePerson(o.pose, pose, aspect) || samePerson(pose, o.pose, aspect));
        if (!dup) out.push({ pose, score });
        else if (score < dup.score - 0.1) Object.assign(dup, { pose, score });
      }
    }
    return out.map((o) => o.pose);
  }

  /** Synchronous version (model on this thread): plan, run every region, merge. */
  update(source: CanvasImageSource, srcW: number, srcH: number, main: Pose[], people: { id: number; landmarks: { x: number; y: number }[] }[], tSec: number): Pose[] {
    if (!this.landmarker || !srcW || !srcH) return main;
    for (const job of this.plan(srcW / srcH, main, people, tSec)) {
      const c = GroupFinder.cropSize(job.rect, srcW, srcH);
      if (this.canvas.width !== c.w || this.canvas.height !== c.h) {
        this.canvas.width = c.w;
        this.canvas.height = c.h;
      }
      this.ctx.drawImage(source, c.sx, c.sy, c.sw, c.sh, 0, 0, c.w, c.h);
      let found: Pose[] = [];
      try {
        found = this.landmarker.detect(this.canvas).landmarks;
      } catch (err) {
        console.warn('group finder', err);
      }
      this.accept(job, found, tSec);
    }
    return this.merge(main);
  }

  /** Debugging: runs every search region once and reports what each finds. */
  probe(source: CanvasImageSource, srcW: number, srcH: number, minShoulder: number) {
    const aspect = srcW / srcH;
    return this.searchRegions(aspect).map((r) => ({
      r,
      poses: this.run(source, srcW, srcH, r).map((p) => ({
        nose: [+p[0].x.toFixed(2), +p[0].y.toFixed(2)],
        ls: [+p[11].x.toFixed(2), +p[11].y.toFixed(2), +(p[11].visibility ?? 0).toFixed(2)],
        rs: [+p[12].x.toFixed(2), +p[12].y.toFixed(2), +(p[12].visibility ?? 0).toFixed(2)],
        why: whyNotPerson(p, aspect, minShoulder),
      })),
    }));
  }

  /** Clears cached results (e.g. a new mock file). */
  reset() {
    this.cache.clear();
  }
}

function dist2(p: Pose, k: { x: number; y: number }[], aspect: number) {
  const a = shoulderCentre(p);
  const b = shoulderCentre(k as Pose);
  return ((a.x - b.x) * aspect) ** 2 + (a.y - b.y) ** 2;
}

function isNear(p: Pose, k: { x: number; y: number }[], aspect: number) {
  const a = shoulderCentre(p);
  const b = shoulderCentre(k as Pose);
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y) < Math.max(0.05, b.sw * 1.0);
}

/**
 * Is there a real face where this pose puts the nose? A real face is skin (or
 * hair, beard) in the segmentation mask; "phantom" people the model imagines
 * on a T-shirt or a background have clothes or background there.
 */
export function faceOnSkin(seg: { labels: Uint8Array; width: number; height: number }, p: Pose): boolean {
  const { labels, width: W, height: H } = seg;
  const sw = Math.hypot((p[LM.leftShoulder].x - p[LM.rightShoulder].x) * W, (p[LM.leftShoulder].y - p[LM.rightShoulder].y) * H);
  const r = Math.max(2, Math.round(sw * 0.1));
  let skin = 0;
  let total = 0;
  for (const i of [LM.nose, 2, 5]) {
    const cx = Math.round(p[i].x * W);
    const cy = Math.round(p[i].y * H);
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        total++;
        const l = labels[y * W + x];
        if (l === 1 || l === 3) skin++; // hair or face skin (hands are "body skin")
      }
    }
  }
  return total === 0 || skin / total > 0.3;
}

/** Does this pose belong to one of these (confirmed) people? Same face. */
export function isKnownPerson(p: Pose, people: { landmarks: { x: number; y: number }[] }[], aspect: number) {
  return people.some((k) => samePerson(p, k.landmarks as Pose, aspect) || samePerson(k.landmarks as Pose, p, aspect));
}
