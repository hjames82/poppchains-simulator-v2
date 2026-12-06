// Runtime settings. Every value can be overridden from the URL, e.g.
//   http://localhost:5173/?demo=1&debug=1&maxPeople=3&model=heavy
const q = new URLSearchParams(location.search);

const num = (key: string, fallback: number) => {
  const v = q.get(key);
  return v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback;
};
const bool = (key: string, fallback: boolean) => {
  const v = q.get(key);
  if (v === null) return fallback;
  return v === '' || v === '1' || v === 'true' || v === 'yes';
};

export type PoseModel = 'lite' | 'full' | 'heavy';

/** Phones and tablets (including iPadOS, which reports itself as a Mac). */
export const isMobile =
  /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent) ||
  (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

export const config = {
  /** Synthetic people instead of a camera, for development without a webcam. */
  demo: bool('demo', false),
  /** Draw tracked landmarks and FPS. */
  debug: q.get('debug') === 'mask' ? true : bool('debug', false),
  /** ?debug=mask also colours what the camera sees: hair, face, neck/skin, clothes. */
  debugMask: q.get('debug') === 'mask',
  /**
   * Mirror the picture like a real mirror. Default: on for a front (selfie)
   * camera or webcam, off for a phone's back camera. ?mirror=0/1 always wins.
   */
  mirror: bool('mirror', (q.get('camera') ?? '') !== 'back' && !q.get('lens')),
  /** True when ?mirror= was given (then the camera type doesn't change it). */
  mirrorExplicit: q.has('mirror'),
  /** Maximum number of people tracked at once. */
  maxPeople: Math.max(1, Math.min(6, num('maxPeople', isMobile ? 3 : 6))),
  /** Pose model: lite (fastest), full, heavy (most accurate; fine on Apple silicon). Phones default to lite. */
  model: (['lite', 'full', 'heavy'].includes(q.get('model') ?? '') ? q.get('model') : /Android/i.test(navigator.userAgent) ? 'lite' : 'full') as PoseModel,
  /** Requested camera resolution: 1080 or 4k. */
  resolution: q.get('res') === '4k' ? '4k' : '1080',
  /**
   * Which camera: "front" (selfie), "back" (a phone's main camera, faces away
   * from the screen), or any text in the camera's name (e.g. "Brio").
   */
  camera: q.get('camera') ?? '',
  /** Back-camera lens on iPhones: ultra (0.5×), wide (1×) or tele (2–5×). Implies camera=back. */
  lens: (['ultra', 'wide', 'tele'].includes(q.get('lens') ?? '') ? q.get('lens') : '') as '' | 'ultra' | 'wide' | 'tele',
  /**
   * Smile to take the photo: when everyone in view smiles for a second, the
   * photo countdown starts. On with a live camera or iPhone; off for test
   * videos (their people smile all the time) unless ?smile=1.
   */
  smileSnap: bool('smile', !q.get('source') || q.get('source') === 'remote' || q.get('source') === 'camera'),
  /** Hand-raise air cursor with dwell-to-click (beta). */
  gestures: bool('gestures', true),
  /** Run hand tracking every Nth camera frame (phones: every 2nd, to save power). */
  handEvery: Math.max(1, num('handEvery', isMobile ? 2 : 1)),
  /** Seconds the fallback (no hand tracking) cursor must rest on a button to press it. */
  dwellSeconds: num('dwell', 1.2),
  /** Seconds with nobody in view before the attract screen returns. */
  idleSeconds: num('idle', 8),
  /** Seconds the QR share screen stays up. */
  shareSeconds: num('shareSeconds', 60),
  /** Photo countdown length. */
  countdown: num('countdown', 3),
  /** Caption drawn on the bottom of each photo. */
  photoCaption: q.get('caption') ?? 'POPP CHAINS',

  /** Run the camera analysis in background threads (smooth drawing, more done in parallel). */
  workers: bool('workers', true),
  /**
   * Where each background model runs: GPU or CPU. Several models on the GPU
   * wait for each other; the CPU has many cores. Letters: pose, groups, seg,
   * hands, e.g. ?delegates=GCCG.
   */
  delegates: (q.get('delegates') ?? 'GCGC').toUpperCase(),
  /** Find more people in groups by also checking zoomed-in parts of the picture. */
  groups: bool('groups', true),
  /** Extra zoomed-in checks per frame for groups (more = finds people faster, costs speed). */
  /** Pose model for the zoomed-in group checks (heavy finds a few more people but is 3× slower). */
  groupModel: (['lite', 'full', 'heavy'].includes(q.get('groupModel') ?? '') ? q.get('groupModel') : isMobile ? 'lite' : 'full') as PoseModel,
  groupBudget: Math.max(0, num('groupBudget', isMobile ? 1 : 2)),
  /** With the iPhone app, the Mac also looks for people in its picture and adds any the phone missed. ?macPose=0 turns it off. */
  macPose: q.get('macPose') !== '0',
  /** Times per second the Mac looks (second opinion). */
  macPoseRate: num('macPoseRate', 6),
  /** Smallest person to track: shoulder width as a fraction of the picture height. */
  minPersonSize: num('minSize', 0.06),
  /**
   * Mock people: use photos/videos instead of the camera. "mock" = every file in
   * the mock folders (← / → to switch), or a single file path/URL.
   */
  source: q.get('source') ?? '',
  /** Put these on everyone automatically (handy with mock people). */
  wearChain: q.get('chain') ?? '',
  /** Put the featured look (catalog.json "featured") on everyone who walks up. ?wear=0 turns it off. */
  autoWear: q.get('wear') !== '0',
  /** iPhone mode: lay links on the body surface measured by LiDAR (B5). ?drape=0 turns it off. */
  drape: q.get('drape') !== '0',
  /** Makes all on-screen controls and text bigger (1.3 = 30% bigger) for viewing from further away. */
  uiScale: Math.min(2, Math.max(0.6, num('uiScale', 1))),
  /** Seconds without use before the product tray shrinks to a slim bar (0 = never). */
  trayHide: num('trayHide', 20),
  /** Body smoothing: steadiness when still (lower = steadier) and how fast it follows movement. */
  smoothMin: num('smoothMin', 1.2),
  smoothBeta: num('smoothBeta', 0),
  /** On-screen coaching ("step back", "come closer"). ?hints=0 turns it off. */
  hints: q.get('hints') !== '0',
  wearPendant: q.get('pendant') ?? '',
  /** Test aid: turn every pendant this many degrees round its cord (180 = show its back). */
  pendantTurn: num('pendantTurn', 0),
  wearLength: num('length', 0),
  /** Mock videos: start frozen at this many seconds (Space toggles pause). */
  mockAt: num('at', -1),
  /** Run hair/face segmentation (hides jewelry behind hair, beards, chin) every Nth frame. */
  segEvery: Math.max(1, num('segEvery', isMobile ? 3 : 2)),
  /** Background mode: hair/face masks per second (more = tighter hiding, slows body tracking). */
  segRate: num('segRate', 12),
  /**
   * Cut the picture into this many overlapping squares for the hair/face/person
   * mask (2 = sharper outlines for Scenes, costs a second model run).
   */
  segTiles: Math.max(1, Math.min(2, num('segTiles', 1))),
  /** Hide jewelry behind hair and face. */
  occlusion: bool('occlusion', true),
  /** Open the fit tuning panel on start (it can also be opened by tapping the logo 3 times). */
  tune: bool('tune', false),
  /** Show the kiosk controls (tray, logo, badges). ?ui=0 = clean picture only. */
  ui: bool('ui', true),
  /** Stream this screen to /display pages. */
  mirrorOut: bool('mirror-out', true),
};

export type Config = typeof config;

/**
 * Body-fit tuning. Defaults here; values saved from the tuning panel (stored on
 * the server in data/fit.json) override them, and URL parameters override both.
 */
export interface Fit {
  /** Typical adult shoulder width in inches; sets how big products appear. */
  shoulderWidthIn: number;
  /** How far above the shoulder line the chain meets the neck (× shoulder width). */
  neckAnchorUp: number;
  /** Half the neck width (× shoulder width). */
  neckHalfWidth: number;
  /** Drop below the shoulder line for a 16" chain, in inches. */
  dropBaseIn: number;
  /** Extra drop per inch of chain length beyond 16". */
  dropPerIn: number;
  /** Chain thickness multiplier. */
  chainScale: number;
  /** Pendant size multiplier. */
  pendantScale: number;
  /** Moves the whole necklace up (+) or down (−), × shoulder width. */
  offsetY: number;
  /** How far out from the neck edges the chain rests (0 = on the neck skin). */
  anchorFlare: number;
  /** How high the chain rises round the back of the neck (× shoulder width). */
  wrapUp: number;
}

export const FIT_DEFAULTS: Fit = {
  shoulderWidthIn: 14.5,
  neckAnchorUp: 0.15,
  neckHalfWidth: 0.17,
  dropBaseIn: 3.4,
  dropPerIn: 0.6,
  chainScale: 1,
  pendantScale: 1,
  offsetY: 0,
  anchorFlare: 0.05,
  wrapUp: 0.09,
};

export const fit: Fit = { ...FIT_DEFAULTS };

/** Keys a URL parameter overrides (they win over saved values). */
const urlFit = (Object.keys(FIT_DEFAULTS) as (keyof Fit)[]).filter((k) => q.get(k) !== null && Number.isFinite(Number(q.get(k))));

export function applyFit(values: Partial<Fit>) {
  for (const k of Object.keys(FIT_DEFAULTS) as (keyof Fit)[]) {
    const v = Number(values[k]);
    if (Number.isFinite(v)) fit[k] = v;
  }
  for (const k of urlFit) fit[k] = Number(q.get(k));
}

applyFit({});

export async function loadSavedFit() {
  try {
    const res = await fetch('/api/fit', { cache: 'no-store' });
    if (res.ok) applyFit(await res.json());
  } catch {
    /* use defaults */
  }
}
