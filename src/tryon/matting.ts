// Person cut-out for background scenes with Robust Video Matting (RVM,
// Lin et al. 2021, Apache-2.0), run in the browser by ONNX Runtime Web on the
// GPU (WebGPU) when available. RVM is a video model: it carries memory from
// frame to frame, so the edge (hair, shoulders) stays steady instead of
// flickering, and it gives a soft alpha rather than a hard 256 px mask.
import * as ort from 'onnxruntime-web/webgpu';

export interface Matte {
  w: number;
  h: number;
  /** Alpha 0..255 per pixel, row 0 = top (unmirrored camera picture). */
  data: Uint8Array;
  at: number;
}

export class Matting {
  private session: ort.InferenceSession | null = null;
  private rec: ort.Tensor[] = [];
  private busy = false;
  private failed = false;
  private ratio: ort.Tensor;
  private input: Float32Array | null = null;
  private canvas = document.createElement('canvas');
  /** Latest cut-out, or null. */
  latest: Matte | null = null;
  /** How long the last run took (ms), for tuning. */
  lastMs = 0;
  runs = 0;
  totalMs = 0;
  backend = '';
  /** 'loading' | 'ready' | error text (for tests). */
  state = 'new';

  constructor(downsample = Number(new URLSearchParams(location.search).get('mattingRatio') ?? 0.4)) {
    this.ratio = new ort.Tensor('float32', new Float32Array([downsample]), [1]);
  }

  get ready() {
    return !!this.session;
  }

  async init() {
    this.state = 'loading';
    try {
      await this.load();
      this.state = 'ready';
    } catch (err) {
      this.state = `error: ${err}`;
      throw err;
    }
  }

  private async load() {
    ort.env.wasm.wasmPaths = `${new URL(import.meta.env.BASE_URL, location.href).href}mediapipe/ort/`;
    const url = `${import.meta.env.BASE_URL}mediapipe/rvm_mobilenetv3_fp32.onnx`;
    const want = new URLSearchParams(location.search).get('mattingEp');
    const providers: ('webgpu' | 'wasm')[] = want === 'wasm' ? ['wasm'] : 'gpu' in navigator ? ['webgpu', 'wasm'] : ['wasm'];
    ort.env.wasm.proxy = new URLSearchParams(location.search).get('mattingProxy') === '1';
    ort.env.wasm.numThreads = Number(new URLSearchParams(location.search).get('mattingThreads') ?? 1);
    for (const ep of providers) {
      try {
        this.session = await ort.InferenceSession.create(url, { executionProviders: [ep], graphOptimizationLevel: 'all' });
        this.backend = ep;
        break;
      } catch (err) {
        console.warn(`Matting: ${ep} unavailable`, err);
        this.state = `${ep} failed: ${err}`;
      }
    }
    if (!this.session) throw new Error('Matting model could not start');
    this.reset();
  }

  /** Forget the video memory (new camera, new scene). */
  reset() {
    const z = () => new ort.Tensor('float32', new Float32Array([0]), [1, 1, 1, 1]);
    this.rec = [z(), z(), z(), z()];
  }

  /**
   * Starts a cut-out of this picture if the previous one has finished (it runs
   * in the background; `latest` updates when done). `source` should be small
   * (about 640 px wide): RVM works on a downscaled copy internally anyway.
   */
  push(source: CanvasImageSource, w: number, h: number) {
    if (!this.session || this.busy || this.failed) return;
    this.busy = true;
    const c = this.canvas;
    if (c.width !== w || c.height !== h) (c.width = w), (c.height = h);
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(source, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    const n = w * h;
    if (!this.input || this.input.length !== n * 3) this.input = new Float32Array(n * 3);
    const inp = this.input;
    for (let i = 0; i < n; i++) {
      inp[i] = px[i * 4] / 255;
      inp[n + i] = px[i * 4 + 1] / 255;
      inp[2 * n + i] = px[i * 4 + 2] / 255;
    }
    const t0 = performance.now();
    const feeds: Record<string, ort.Tensor> = {
      src: new ort.Tensor('float32', inp, [1, 3, h, w]),
      r1i: this.rec[0],
      r2i: this.rec[1],
      r3i: this.rec[2],
      r4i: this.rec[3],
      downsample_ratio: this.ratio,
    };
    this.session
      .run(feeds)
      .then(async (out) => {
        this.rec = [out.r1o, out.r2o, out.r3o, out.r4o];
        const pha = (await out.pha.getData()) as Float32Array;
        const data = new Uint8Array(n);
        for (let i = 0; i < n; i++) data[i] = Math.max(0, Math.min(255, pha[i] * 255));
        this.latest = { w, h, data, at: performance.now() };
        this.lastMs = performance.now() - t0;
        this.runs++;
        this.totalMs += this.lastMs;
        out.fgr.dispose?.();
      })
      .catch((err) => {
        console.warn('Matting failed; using the basic outline', err);
        this.failed = true;
      })
      .finally(() => {
        this.busy = false;
      });
  }
}
