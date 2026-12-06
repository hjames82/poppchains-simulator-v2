# Popp Chains Camera (simulator v2)

A browser camera app with live face filters and a second-monitor output.
It combines the camera + filter experience from
[snapchat-clone](https://github.com/hjames82/snapchat-clone) with the face tracking from
[jeelizFaceFilter](https://github.com/hjames82/jeelizFaceFilter), under the Popp Chains name.

## What it does

- **Chains (try-on)**: the Popp team chains and pendants drawn on everyone in view, live, using body
  tracking (MediaPipe pose) to find each person's neck and shoulders. Pick a team look from the row at
  the bottom (T2, Backstreet Gamers, Steelton Steamrollers, …). The looks, chains and pendants come from
  `public/catalog.json`; the 3D models are in `public/models/`. This is the first app's chain fitting
  (repo `popp-chains-simulator`), brought over in `src/tryon/`.

- **Live face filters**: None, Dog (tongue pops out when you open your mouth), Bees, Halloween
  (spiders when you open your mouth), Deform, and Liberty (up to 4 faces).
- **Snaps**: shutter button (or Space), optional 3/5/10 second countdown, flash and shutter sound.
  Snaps show in a tray; open one to download, share, show it on the output monitor, or delete it.
- **Monitor output**: **Open output** opens a second window that plays the filtered feed full screen,
  meant for a TV, projector or second monitor. It mirrors the countdown and shows each new snap for a
  few seconds. In Chrome/Edge the app can place the window straight onto the other screen (it asks for
  the "window management" permission); otherwise drag the window over. Click the button at the top
  of the output window, or press **F**, to go full screen.
- **Settings**: pick the camera (e.g. an external USB camera), landscape 16:9 or portrait 9:16 framing,
  mirror on/off, fill vs. fit on the output, and whether the Popp Chains logo shows on the output.
- Keyboard: **Space/Enter** take a snap, **← →** change filter, **Esc** closes dialogs. A presentation
  clicker that sends arrow keys works too.

## Run it

Requires Node 20+.

```bash
npm install        # also downloads the body-tracking models into public/mediapipe (first time)
npm start          # builds and serves the app at http://localhost:5180 (use this in the shop)
npm run dev        # http://localhost:5173
npm run build      # static site in dist/
npm run preview    # serve dist/
```

Camera access needs `https://` or `localhost`. The built `dist/` folder is a static site and can be
hosted anywhere that serves HTTPS.

Best in Chrome or Edge on a laptop/desktop with a webcam. Safari and Firefox work for the camera and
filters; automatic placement on the second screen is Chrome/Edge only.

## How it fits together

```
index.html            operator app (React + TypeScript, Vite)
output.html           monitor output window
public/vendor/jeeliz  Jeeliz FaceFilter runtime, helpers, THREE.js r97, neural net
public/filters        filter runtime + one file per filter, and their 3D assets
src/App.tsx           camera UI, snaps, settings
src/lib/output.ts     opens/places the output window and shares the live stream
src/output/           output window page
```

- `public/filters/runtime.js` wraps the Jeeliz API (`PoppFilters.start/stop`) so filters can be
  switched on one canvas. Each filter registers with `PoppFilters.register(name, { label, create })`.
  To add a filter, drop a new file in `public/filters/`, add its assets under
  `public/filters/assets/<name>/`, and add a `<script>` tag for it in `index.html`.
- The output window gets the filtered canvas as a live video stream (`canvas.captureStream()`),
  pulled from the operator window, so there is no server and no extra latency. Countdown and snap
  events go over a `BroadcastChannel`.

## Credits and licenses

- Face tracking and the filter 3D assets: [Jeeliz FaceFilter](https://github.com/jeeliz/jeelizFaceFilter),
  Apache 2.0 (see `public/vendor/jeeliz/LICENSE`).
- Filter code and filter icons adapted from [snapchat-clone](https://github.com/TowhidKashem/snapchat-clone)
  by Towhid Kashem, MIT.

To show it on a TV or monitor: open http://localhost:5180 in Chrome, allow the camera (⚙️ Settings →
Camera picks a USB camera or your iPhone), click **Open output** and press **F** in the new window.

Testing without people in front of the camera: `?testVideo=<url of a video>` plays a video instead.

## Phone app (iPhone and Android)

The same app also runs as a phone app, wrapped with [Capacitor](https://capacitorjs.com) 8.
App name **Popp Chains**, app id `com.poppchains.camera`. It asks for the camera the first time it opens. On the phone it fills the whole screen, uses the
front (selfie) camera, and hides the monitor-output button.
Needs Node 22+.

**Android** (needs the Android SDK and Java 21; Android Studio includes both):

1. On the phone: turn on Developer options and USB debugging, plug it in, set USB mode to
   File transfer and tap Allow on the debugging prompt.
2. Run:

```bash
export JAVA_HOME=$(/usr/libexec/java_home -v 21)   # Java 21 (Temurin or Android Studio JBR)
npm run android:build                # builds the web app and the debug APK
npm run android:install              # installs and opens it on the plugged-in phone (needs adb on PATH)
```

**iPhone** (needs Xcode; signed with the Popp Space, LLC team):

```bash
npm run ios:open     # builds the web app, copies it in, opens Xcode
```

In Xcode pick the plugged-in iPhone at the top and press Run. The first time, on the phone, trust the
developer under Settings → General → VPN & Device Management if asked.

After changing the web app, run `npm run cap:sync` (or the build commands above) so the phone apps get
the new version.
