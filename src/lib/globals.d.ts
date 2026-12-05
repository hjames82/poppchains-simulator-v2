// Globals provided by the classic scripts in index.html (public/filters/runtime.js).
export {};

declare global {
  interface PoppFilterInfo {
    name: string;
    label: string;
  }
  interface PoppFilterStartOptions {
    canvasId: string;
    filter: string;
    deviceId?: string;
    width: number;
    height: number;
  }
  interface PoppFiltersApi {
    list(): PoppFilterInfo[];
    start(options: PoppFilterStartOptions): Promise<{ videoElement: HTMLVideoElement; canvas: HTMLCanvasElement }>;
    stop(): Promise<void>;
    current(): string | null;
    onRender(fn: () => void): () => void;
  }
  interface Window {
    PoppFilters: PoppFiltersApi;
    /** Called by the output window to get the live feed. */
    poppGetOutputStream?: () => MediaStream | null;
  }
  interface ScreenDetailed extends Screen {
    availLeft: number;
    availTop: number;
    left: number;
    top: number;
    isPrimary: boolean;
    isInternal: boolean;
    label: string;
  }
  interface ScreenDetails extends EventTarget {
    screens: ScreenDetailed[];
    currentScreen: ScreenDetailed;
  }
  interface Window {
    getScreenDetails?: () => Promise<ScreenDetails>;
  }
}
