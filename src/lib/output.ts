import { CHANNEL_NAME, type OutputMessage, type OutputReply } from './channel';

export type ScreenOption = { id: string; label: string; screen: ScreenDetailed | null };

/**
 * Drives the monitor output window (output.html).
 *
 * The live feed is the filter canvas turned into a MediaStream with
 * canvas.captureStream(). The output window is same-origin, so it pulls the
 * stream straight from this window (window.opener.poppGetOutputStream) and
 * plays it full screen. Small state messages (mirror, countdown, snaps) go
 * over a BroadcastChannel.
 */
export class OutputController {
  private win: Window | null = null;
  private stream: MediaStream | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private channel = new BroadcastChannel(CHANNEL_NAME);
  private settings: Extract<OutputMessage, { type: 'settings' }> = {
    type: 'settings',
    mirror: true,
    fit: 'contain',
    showBrand: true
  };
  private pollId: number | null = null;
  onOpenChange: (open: boolean) => void = () => {};

  constructor() {
    window.poppGetOutputStream = () => this.stream;
    this.channel.onmessage = (event: MessageEvent<OutputReply>) => {
      if (event.data.type === 'ready') {
        this.post(this.settings);
      } else if (event.data.type === 'closing') {
        this.handleClosed();
      }
    };
    window.addEventListener('beforeunload', () => this.close());
  }

  /** Point the output at the canvas the filters render into. */
  setCanvas(canvas: HTMLCanvasElement) {
    if (canvas === this.canvas && this.stream) return;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.canvas = canvas;
    this.stream = canvas.captureStream(30);
    this.post({ type: 'stream-changed' });
  }

  updateSettings(partial: Partial<Omit<typeof this.settings, 'type'>>) {
    this.settings = { ...this.settings, ...partial };
    this.post(this.settings);
  }

  post(msg: OutputMessage) {
    this.channel.postMessage(msg);
  }

  isOpen() {
    return !!this.win && !this.win.closed;
  }

  /** Screens the output can go to. Asks for the browser's window placement permission when supported. */
  async listScreens(): Promise<ScreenOption[]> {
    if (!window.getScreenDetails) {
      return [{ id: 'window', label: 'New window (drag it to the other monitor)', screen: null }];
    }
    try {
      const details = await window.getScreenDetails();
      return details.screens.map((s, i) => ({
        id: String(i),
        label: `${s.label || `Screen ${i + 1}`} · ${s.width}×${s.height}${s.isPrimary ? ' (main)' : ''}`,
        screen: s
      }));
    } catch {
      return [{ id: 'window', label: 'New window (drag it to the other monitor)', screen: null }];
    }
  }

  open(screen: ScreenDetailed | null) {
    let features = 'popup';
    if (screen) {
      features += `,left=${screen.availLeft},top=${screen.availTop},width=${screen.availWidth},height=${screen.availHeight}`;
    } else {
      features += ',width=1280,height=720';
    }
    if (this.isOpen()) {
      try {
        if (screen) {
          this.win!.moveTo(screen.availLeft, screen.availTop);
          this.win!.resizeTo(screen.availWidth, screen.availHeight);
        }
        this.win!.focus();
        return true;
      } catch {
        /* fall through and reopen */
      }
    }
    this.win = window.open('./output.html', 'popp-chains-output', features);
    if (!this.win) return false;
    this.onOpenChange(true);
    if (this.pollId) window.clearInterval(this.pollId);
    this.pollId = window.setInterval(() => {
      if (!this.isOpen()) this.handleClosed();
    }, 1000);
    return true;
  }

  close() {
    if (this.win && !this.win.closed) this.win.close();
    this.handleClosed();
  }

  private handleClosed() {
    if (this.pollId) window.clearInterval(this.pollId);
    this.pollId = null;
    this.win = null;
    this.onOpenChange(false);
  }
}
