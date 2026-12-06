import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilterBar } from './components/FilterBar';
import { LookBar, type LookInfo } from './components/LookBar';
import { SceneBar, type SceneInfo } from './components/SceneBar';
import { SCENES } from './tryon/scenes';
import { TryOn, getCatalog } from './tryon/engine';
import { OutputController, type ScreenOption } from './lib/output';
import { captureCanvas, downloadSnap, shareSnap, type Snap } from './lib/snap';
import { beep, shutter } from './lib/sound';
import { Capacitor } from '@capacitor/core';

const CANVAS_ID = 'popp-canvas';
const SIZES = {
  landscape: { width: 1280, height: 720 },
  portrait: { width: 720, height: 1280 }
} as const;
type Orientation = keyof typeof SIZES;

const output = new OutputController();
// Running as the installed iPhone/Android app: full-screen portrait camera, no monitor output.
const IS_PHONE = Capacitor.isNativePlatform();

export default function App() {
  const filters = useMemo(() => window.PoppFilters.list(), []);
  const [filter, setFilter] = useState('none');
  // "chains": Popp team chains on people's necks (body tracking). "filters": the fun face filters.
  const [mode, setMode] = useState<'chains' | 'filters'>('chains');
  const [looks, setLooks] = useState<LookInfo[]>([]);
  // Which row is showing under the picture. Scenes work together with chains.
  const [tab, setTab] = useState<'chains' | 'scenes' | 'filters'>('chains');
  // ?scene=<id> starts with that background scene (e.g. gold, studio).
  const [scene, setScene] = useState(() => new URLSearchParams(location.search).get('scene') ?? '');
  const [scenes, setScenes] = useState<SceneInfo[]>([{ id: '', name: 'Real room' }, ...SCENES.map((x) => ({ id: x.id, name: x.name, sub: x.sub }))]);
  const [look, setLook] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>(() => localStorage.getItem('popp.deviceId') ?? '');
  const [orientation, setOrientation] = useState<Orientation>(
    () => (IS_PHONE ? 'portrait' : (localStorage.getItem('popp.orientation') as Orientation) || 'landscape')
  );
  const [mirror, setMirror] = useState(true);
  const [timer, setTimer] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [flash, setFlash] = useState(false);
  const [snaps, setSnaps] = useState<Snap[]>([]);
  const [preview, setPreview] = useState<Snap | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [retry, setRetry] = useState(0);

  const [outputOpen, setOutputOpen] = useState(false);
  const [screens, setScreens] = useState<ScreenOption[]>([]);
  const [screenId, setScreenId] = useState('');
  const [fit, setFit] = useState<'contain' | 'cover'>('contain');
  const [showBrand, setShowBrand] = useState(true);
  const [snapHold, setSnapHold] = useState(4);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chainCanvasRef = useRef<HTMLCanvasElement>(null);
  const tryOn = useRef<TryOn | null>(null);
  const busy = useRef(false);
  const size = SIZES[orientation];
  // The chains canvas is drawn at full HD for a sharp picture on the monitor.
  const chainSize = orientation === 'landscape' ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 };
  // The size the chains picture is actually drawn at (the camera's shape on a computer).
  const [chainDims, setChainDims] = useState<{ width: number; height: number }>(chainSize);
  const [hint, setHint] = useState('');

  // The team looks (chain + pendant) from public/catalog.json.
  useEffect(() => {
    getCatalog()
      .then((c) => {
        const list: LookInfo[] = c.looks.map((l) => {
          const chain = c.chains.find((x) => x.id === l.chain);
          return { id: l.id, name: l.name, subtitle: l.subtitle, colors: chain?.colors ?? ['#d4af37'] };
        });
        setLooks(list);
        setLook((cur) => cur || (c.featured?.look && list.some((l) => l.id === c.featured!.look) ? c.featured.look : (list[0]?.id ?? '')));
      })
      .catch((e: Error) => setError(`Could not load the chains: ${e.message}`));
  }, []);

  // Chains mode: start body tracking + chain drawing on its own canvas.
  useEffect(() => {
    if (mode !== 'chains') return;
    let cancelled = false;
    const canvas = chainCanvasRef.current!;
    tryOn.current ??= new TryOn(canvas);
    const engine = tryOn.current;
    setLoading(true);
    setError(null);
    window.PoppFilters.stop();
    engine
      .start({ ...chainSize, deviceId: deviceId || undefined, mirror, matchCamera: !IS_PHONE })
      .then(() => {
        if (cancelled) return;
        setChainDims(engine.size);
        engine.setScene(sceneRef.current || null);
        // Preview pictures for the scene buttons (same order: real room, then each scene).
        const cards = engine.sceneCards();
        setScenes((list) => list.map((x, i) => ({ ...x, img: cards[i]?.img })));
        engine.onHint = setHint;
        engine.setLook(lookRef.current || null);
        output.setCanvas(canvas);
        setLoading(false);
        navigator.mediaDevices
          ?.enumerateDevices()
          .then((list) => setDevices(list.filter((d) => d.kind === 'videoinput')))
          .catch(() => {});
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setLoading(false);
        setError(describeError(e.name === 'NotAllowedError' ? 'WEBCAM_UNAVAILABLE' : e.message));
      });
    return () => {
      cancelled = true;
      engine.stop();
    };
  }, [mode, deviceId, orientation, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  const sceneRef = useRef(scene);
  useEffect(() => {
    sceneRef.current = scene;
    tryOn.current?.setScene(scene || null);
  }, [scene]);
  useEffect(() => {
    setMode(tab === 'filters' ? 'filters' : 'chains');
  }, [tab]);

  const lookRef = useRef(look);
  useEffect(() => {
    lookRef.current = look;
    tryOn.current?.setLook(look || null);
  }, [look]);
  useEffect(() => {
    tryOn.current?.setMirror(mirror);
  }, [mirror]);

  // Start (or switch) the face filter whenever filter, camera or orientation changes.
  useEffect(() => {
    if (mode !== 'filters') return;
    let cancelled = false;
    const canvas = canvasRef.current!;
    canvas.width = size.width;
    canvas.height = size.height;
    setLoading(true);
    setError(null);
    window.PoppFilters.start({ canvasId: CANVAS_ID, filter, deviceId: deviceId || undefined, ...size })
      .then(({ canvas: cv }) => {
        if (cancelled) return;
        output.setCanvas(cv);
        setLoading(false);
        navigator.mediaDevices
          ?.enumerateDevices()
          .then((list) => setDevices(list.filter((d) => d.kind === 'videoinput')))
          .catch(() => {});
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setLoading(false);
        setError(describeError(e.message));
      });
    return () => {
      cancelled = true;
    };
  }, [mode, filter, deviceId, orientation, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    output.onOpenChange = setOutputOpen;
  }, []);

  useEffect(() => {
    // The chains canvas is already drawn as a mirror (so pendant logos read the right way round).
    output.updateSettings({ mirror: mode === 'filters' && mirror, fit, showBrand });
  }, [mode, mirror, fit, showBrand]);

  useEffect(() => {
    localStorage.setItem('popp.deviceId', deviceId);
  }, [deviceId]);
  useEffect(() => {
    localStorage.setItem('popp.orientation', orientation);
  }, [orientation]);

  const takeSnap = useCallback(async () => {
    if (busy.current || loading || error) return;
    busy.current = true;
    for (let n = timer; n > 0; n--) {
      setCountdown(n);
      output.post({ type: 'countdown', value: n });
      beep(n === 1 ? 1320 : 880);
      await new Promise((r) => setTimeout(r, 1000));
    }
    setCountdown(null);
    output.post({ type: 'countdown', value: null });

    const dataUrl = mode === 'chains' ? captureCanvas(chainCanvasRef.current!, false) : captureCanvas(canvasRef.current!, mirror);
    shutter();
    setFlash(true);
    setTimeout(() => setFlash(false), 450);
    const snap: Snap = { id: crypto.randomUUID(), dataUrl, takenAt: Date.now(), filter: mode === 'chains' ? look : filter };
    setSnaps((s) => [snap, ...s].slice(0, 30));
    if (snapHold > 0) output.post({ type: 'snap', dataUrl, holdMs: snapHold * 1000 });
    busy.current = false;
  }, [timer, mirror, filter, mode, look, loading, error, snapHold]);

  // Space bar / Enter = shutter, arrow keys = change filter (handy with a presenter clicker).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('select, input, textarea')) return;
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        void takeSnap();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const step = e.key === 'ArrowRight' ? 1 : -1;
        if (tab === 'scenes') {
          const i = scenes.findIndex((x) => x.id === scene);
          setScene(scenes[(i + step + scenes.length) % scenes.length].id);
        } else if (mode === 'chains' && looks.length) {
          const i = looks.findIndex((l) => l.id === look);
          setLook(looks[(i + step + looks.length) % looks.length].id);
        } else {
          const i = filters.findIndex((f) => f.name === filter);
          setFilter(filters[(i + step + filters.length) % filters.length].name);
        }
      } else if (e.key === 'Escape') {
        setPreview(null);
        setPanelOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [takeSnap, filters, filter, mode, looks, look, tab, scenes, scene]);

  const loadScreens = async () => {
    const list = await output.listScreens();
    setScreens(list);
    if (!list.find((s) => s.id === screenId)) {
      const external = list.find((s) => s.screen && !s.screen.isPrimary) ?? list[0];
      setScreenId(external.id);
    }
    return list;
  };

  const openOutput = async () => {
    const list = screens.length ? screens : await loadScreens();
    const chosen = list.find((s) => s.id === screenId) ?? list.find((s) => s.screen && !s.screen.isPrimary) ?? list[0];
    if (!output.open(chosen?.screen ?? null)) {
      alert('The output window was blocked. Allow pop-ups for this site and try again.');
    }
  };

  return (
    <div className={`app ${orientation}${IS_PHONE ? ' phone' : ''}`}>
      <header className="topbar">
        <div className="wordmark" aria-label="Popp Chains">
          <span className="ring a" />
          <span className="ring b" />
          Popp Chains
        </div>
        <div className="top-actions">
          <button
            type="button"
            hidden={IS_PHONE}
            className={`pill ${outputOpen ? 'live' : ''}`}
            onClick={() => (outputOpen ? output.close() : void openOutput())}
            title="Show the live feed on another monitor"
          >
            <span className="dot" />
            {outputOpen ? 'Output live' : 'Open output'}
          </button>
          <button type="button" className="icon-btn" aria-label="Settings" onClick={() => setPanelOpen((o) => !o)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3.3h-4l-.4 2.6a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1l.4 2.6h4l.4-2.6a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"
                transform="translate(-1 0)"
              />
            </svg>
          </button>
        </div>
      </header>

      <main className="stage-wrap">
        <div
          className="stage"
          style={
            {
              aspectRatio: mode === 'chains' ? `${chainDims.width} / ${chainDims.height}` : `${size.width} / ${size.height}`,
              '--ar': mode === 'chains' ? chainDims.width / chainDims.height : size.width / size.height
            } as React.CSSProperties
          }
        >
          <canvas id={CANVAS_ID} ref={canvasRef} className={mirror ? 'mirror' : ''} hidden={mode !== 'filters'} />
          <canvas ref={chainCanvasRef} hidden={mode !== 'chains'} />
          {mode === 'chains' && hint && !loading && <div className="hint">{hint}</div>}
          {loading && (
            <div className="overlay">
              <div className="spinner" />
              <p>Starting camera…</p>
            </div>
          )}
          {error && (
            <div className="overlay error">
              <p>{error}</p>
              <button type="button" className="pill" onClick={() => setRetry((n) => n + 1)}>
                Try again
              </button>
            </div>
          )}
          {countdown !== null && <div className="countdown">{countdown}</div>}
          {flash && <div className="flash" />}
          {mode === 'filters' && (filter === 'dog' || filter === 'halloween') && !loading && <div className="hint">Open your mouth!</div>}
        </div>
      </main>

      <footer className="controls">
        <div className="gallery">
          {snaps.slice(0, 4).map((s) => (
            <button key={s.id} type="button" className="thumb" onClick={() => setPreview(s)}>
              <img src={s.dataUrl} alt="Snap" />
            </button>
          ))}
          {snaps.length > 4 && <span className="more">+{snaps.length - 4}</span>}
        </div>
        <button
          type="button"
          className="shutter"
          aria-label="Take snap"
          disabled={loading || !!error}
          onClick={() => void takeSnap()}
        >
          {timer > 0 && <span className="timer-badge">{timer}s</span>}
        </button>
        <div className="spacer" />
        <div className="mode-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'chains'} className={tab === 'chains' ? 'on' : ''} onClick={() => setTab('chains')}>
            Chains
          </button>
          <button type="button" role="tab" aria-selected={tab === 'scenes'} className={tab === 'scenes' ? 'on' : ''} onClick={() => setTab('scenes')}>
            Scenes
          </button>
          <button type="button" role="tab" aria-selected={tab === 'filters'} className={tab === 'filters' ? 'on' : ''} onClick={() => setTab('filters')}>
            Face filters
          </button>
        </div>
        {tab === 'chains' ? (
          <LookBar looks={looks} active={look} onSelect={setLook} />
        ) : tab === 'scenes' ? (
          <SceneBar scenes={scenes} active={scene} onSelect={setScene} />
        ) : (
          <FilterBar filters={filters} active={filter} disabled={false} onSelect={setFilter} />
        )}
      </footer>

      {panelOpen && (
        <aside className="panel">
          <div className="panel-head">
            <h2>Settings</h2>
            <button type="button" className="icon-btn" aria-label="Close" onClick={() => setPanelOpen(false)}>
              ×
            </button>
          </div>

          <section>
            <h3>Camera</h3>
            <label>
              Camera
              <select value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                <option value="">{IS_PHONE ? 'Front camera' : 'iPhone (automatic)'}</option>
                {devices.map((d, i) => (
                  <option key={d.deviceId || i} value={d.deviceId}>
                    {d.label || `Camera ${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
            <label hidden={IS_PHONE}>
              Frame
              <select value={orientation} onChange={(e) => setOrientation(e.target.value as Orientation)}>
                <option value="landscape">Landscape 16:9 (TV / monitor)</option>
                <option value="portrait">Portrait 9:16 (vertical screen)</option>
              </select>
            </label>
            <label className="row">
              <input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} />
              Mirror image
            </label>
            <label>
              Snap timer
              <select value={timer} onChange={(e) => setTimer(Number(e.target.value))}>
                <option value={0}>Off</option>
                <option value={3}>3 seconds</option>
                <option value={5}>5 seconds</option>
                <option value={10}>10 seconds</option>
              </select>
            </label>
          </section>

          <section>
            <h3>Monitor output</h3>
            <label>
              Show on
              <select value={screenId} onFocus={() => void loadScreens()} onChange={(e) => setScreenId(e.target.value)}>
                {screens.length === 0 && <option value="">Detect screens…</option>}
                {screens.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Picture
              <select value={fit} onChange={(e) => setFit(e.target.value as 'contain' | 'cover')}>
                <option value="cover">Fill the screen (crop edges)</option>
                <option value="contain">Fit whole picture (black bars)</option>
              </select>
            </label>
            <label>
              Show each snap on output for
              <select value={snapHold} onChange={(e) => setSnapHold(Number(e.target.value))}>
                <option value={0}>Don't show snaps</option>
                <option value={2}>2 seconds</option>
                <option value={4}>4 seconds</option>
                <option value={8}>8 seconds</option>
              </select>
            </label>
            <label className="row">
              <input type="checkbox" checked={showBrand} onChange={(e) => setShowBrand(e.target.checked)} />
              Show Popp Chains logo on output
            </label>
            <div className="btn-row">
              <button type="button" className="pill primary" onClick={() => void openOutput()}>
                {outputOpen ? 'Move output to this screen' : 'Open output'}
              </button>
              {outputOpen && (
                <button type="button" className="pill" onClick={() => output.close()}>
                  Close output
                </button>
              )}
            </div>
            <p className="help">
              In the output window, click the button at the top or press F to go full screen. Shortcuts here: Space takes
              a snap, ← → change filters.
            </p>
          </section>
        </aside>
      )}

      {preview && (
        <div className="modal" onClick={() => setPreview(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <img src={preview.dataUrl} alt="Snap preview" />
            <div className="btn-row">
              <button type="button" className="pill primary" onClick={() => downloadSnap(preview)}>
                Download
              </button>
              <button type="button" className="pill" onClick={() => void shareSnap(preview).then((ok) => ok || downloadSnap(preview))}>
                Share
              </button>
              <button
                type="button"
                className="pill"
                onClick={() => output.post({ type: 'snap', dataUrl: preview.dataUrl, holdMs: Math.max(snapHold, 4) * 1000 })}
              >
                Show on output
              </button>
              <button
                type="button"
                className="pill danger"
                onClick={() => {
                  setSnaps((s) => s.filter((x) => x.id !== preview.id));
                  setPreview(null);
                }}
              >
                Delete
              </button>
              <button type="button" className="pill" onClick={() => setPreview(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function describeError(code: string) {
  if (/WEBCAM_UNAVAILABLE|NotAllowed|Permission/i.test(code)) {
    return 'Camera access was blocked or no camera was found. Allow camera access in the browser and try again.';
  }
  if (/GL_INCOMPATIBLE|WEBGL/i.test(code)) {
    return 'This browser or graphics card does not support WebGL, which face tracking needs.';
  }
  return `The camera could not start (${code}).`;
}
