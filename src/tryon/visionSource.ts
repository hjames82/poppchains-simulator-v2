// Camera picture + person cut-out from the "Popp Vision" Mac helper
// (mac-helper/), which films with the iPhone and cuts people out with Apple's
// Vision framework. Both arrive together per frame, so they always line up.
export interface VisionMask {
  w: number;
  h: number;
  /** 0..255 per pixel, row 0 = top, unmirrored (same view as the picture). */
  data: Uint8Array;
}

export class VisionSource {
  /** The latest picture (drawn here as frames arrive). */
  readonly canvas = document.createElement('canvas');
  /** Goes up by one for each new picture. */
  frameId = 0;
  mask: VisionMask | null = null;
  /** Frames received per second (for tests). */
  fps = 0;
  private ws: WebSocket | null = null;
  private decoding = false;
  private pending: ArrayBuffer | null = null;
  private count = 0;
  private countAt = performance.now();

  constructor(readonly url = 'ws://localhost:5190') {}

  /** Connects and waits for the first picture; false if the helper isn't running. */
  connect(timeoutMs = 2500): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (!ok) this.close();
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch {
        return finish(false);
      }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.onerror = () => finish(false);
      ws.onclose = () => finish(false);
      ws.onmessage = (e) => {
        this.pending = e.data as ArrayBuffer; // keep only the newest
        void this.decode().then(() => finish(this.frameId > 0));
      };
    });
  }

  private async decode() {
    if (this.decoding) return;
    this.decoding = true;
    try {
      while (this.pending) {
        const buf = this.pending;
        this.pending = null;
        const view = new DataView(buf);
        const hl = view.getUint32(0);
        const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl))) as { w: number; h: number; mw: number; mh: number; jpeg: number };
        const jpegStart = 4 + hl;
        const bmp = await createImageBitmap(new Blob([new Uint8Array(buf, jpegStart, h.jpeg)], { type: 'image/jpeg' }));
        const c = this.canvas;
        if (c.width !== bmp.width || c.height !== bmp.height) (c.width = bmp.width), (c.height = bmp.height);
        c.getContext('2d')!.drawImage(bmp, 0, 0);
        bmp.close();
        this.mask = { w: h.mw, h: h.mh, data: new Uint8Array(buf, jpegStart + h.jpeg, h.mw * h.mh) };
        this.frameId++;
        this.count++;
        const now = performance.now();
        if (now - this.countAt > 2000) {
          this.fps = (this.count * 1000) / (now - this.countAt);
          this.count = 0;
          this.countAt = now;
        }
      }
    } finally {
      this.decoding = false;
    }
  }

  close() {
    if (this.ws) {
      this.ws.onclose = this.ws.onerror = this.ws.onmessage = null;
      this.ws.close();
    }
    this.ws = null;
  }
}
