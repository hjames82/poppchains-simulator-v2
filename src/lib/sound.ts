// Tiny synthesized shutter / beep sounds, so no audio files are needed.
let ctx: AudioContext | null = null;
function audio() {
  ctx ??= new AudioContext();
  return ctx;
}

export function beep(freq = 880, ms = 90) {
  const a = audio();
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.15, a.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, a.currentTime + ms / 1000);
  osc.connect(gain).connect(a.destination);
  osc.start();
  osc.stop(a.currentTime + ms / 1000);
}

export function shutter() {
  const a = audio();
  const len = Math.floor(a.sampleRate * 0.12);
  const buffer = a.createBuffer(1, len, a.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
  const src = a.createBufferSource();
  const gain = a.createGain();
  gain.gain.value = 0.35;
  src.buffer = buffer;
  src.connect(gain).connect(a.destination);
  src.start();
}
