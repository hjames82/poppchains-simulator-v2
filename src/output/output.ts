import './output.css';
import { CHANNEL_NAME, type OutputMessage, type OutputReply } from '../lib/channel';

// Monitor output: plays the operator app's filtered feed full screen.

document.body.innerHTML = `
  <main id="stage" class="fit-contain mirror">
    <video id="feed" autoplay muted playsinline></video>
    <img id="snap" alt="" />
    <div id="countdown"></div>
    <div id="flash"></div>
    <div id="brand"><span class="ring a"></span><span class="ring b"></span>Popp Chains</div>
    <div id="notice"></div>
    <button id="fs-hint" type="button">Click or press F for full screen</button>
  </main>
`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = $('stage');
const feed = $<HTMLVideoElement>('feed');
const snap = $<HTMLImageElement>('snap');
const countdown = $('countdown');
const flash = $('flash');
const brand = $('brand');
const notice = $('notice');
const fsHint = $<HTMLButtonElement>('fs-hint');

const channel = new BroadcastChannel(CHANNEL_NAME);
const reply = (msg: OutputReply) => channel.postMessage(msg);

function attachStream() {
  let stream: MediaStream | null = null;
  try {
    stream = (window.opener as Window | null)?.poppGetOutputStream?.() ?? null;
  } catch {
    stream = null;
  }
  if (stream) {
    feed.srcObject = stream;
    feed.play().catch(() => {});
    notice.textContent = '';
    notice.hidden = true;
  } else {
    feed.srcObject = null;
    notice.hidden = false;
    notice.textContent = window.opener
      ? 'Waiting for the camera…'
      : 'Open this window from the Popp Chains camera app (Output → Open output).';
  }
}

let snapTimer: number | undefined;
channel.onmessage = (event: MessageEvent<OutputMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'stream-changed':
      attachStream();
      break;
    case 'settings':
      stage.classList.toggle('mirror', msg.mirror);
      stage.classList.toggle('fit-contain', msg.fit === 'contain');
      stage.classList.toggle('fit-cover', msg.fit === 'cover');
      brand.hidden = !msg.showBrand;
      break;
    case 'countdown':
      countdown.textContent = msg.value ? String(msg.value) : '';
      countdown.classList.toggle('show', !!msg.value);
      break;
    case 'snap':
      flash.classList.remove('go');
      void flash.offsetWidth;
      flash.classList.add('go');
      snap.src = msg.dataUrl;
      snap.classList.add('show');
      window.clearTimeout(snapTimer);
      snapTimer = window.setTimeout(() => snap.classList.remove('show'), msg.holdMs);
      break;
  }
};

function toggleFullscreen() {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else {
    document.documentElement.requestFullscreen().catch(() => {});
  }
}
stage.addEventListener('dblclick', toggleFullscreen);
fsHint.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleFullscreen();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'f' || e.key === 'F') toggleFullscreen();
});
document.addEventListener('fullscreenchange', () => {
  fsHint.hidden = !!document.fullscreenElement;
});

// Hide the cursor and hint when idle.
let idleTimer: number | undefined;
function wake() {
  stage.classList.remove('idle');
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => stage.classList.add('idle'), 2500);
}
window.addEventListener('mousemove', wake);
wake();

window.addEventListener('beforeunload', () => reply({ type: 'closing' }));

attachStream();
reply({ type: 'ready' });
