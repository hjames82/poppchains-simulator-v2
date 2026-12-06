// Copies the MediaPipe WASM runtime out of node_modules and downloads the pose
// model once, so the kiosk can run fully offline after the first setup.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'mediapipe');
const wasmSrc = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const wasmOut = join(outDir, 'wasm');

const MODELS = {
  'pose_landmarker_lite.task':
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  'pose_landmarker_full.task':
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
  // Robust Video Matting (Lin et al., Apache-2.0): clean person cut-out for background scenes.
  'rvm_mobilenetv3_fp32.onnx': 'https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx',
  'selfie_multiclass_256x256.tflite':
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
};

// ONNX Runtime Web's WASM/WebGPU runtime (runs the matting model).
const ortSrc = join(root, 'node_modules', 'onnxruntime-web', 'dist');
const ortOut = join(outDir, 'ort');
mkdirSync(ortOut, { recursive: true });
for (const f of readdirSync(ortSrc)) if (/^ort-wasm.*\.(wasm|mjs)$/.test(f)) copyFileSync(join(ortSrc, f), join(ortOut, f));

mkdirSync(wasmOut, { recursive: true });
for (const f of readdirSync(wasmSrc)) copyFileSync(join(wasmSrc, f), join(wasmOut, f));

for (const [name, url] of Object.entries(MODELS)) {
  const dest = join(outDir, name);
  if (existsSync(dest) && statSync(dest).size > 1000) continue;
  process.stdout.write(`Downloading ${name} ... `);
  const res = await fetch(url);
  if (!res.ok) {
    console.error(`failed (${res.status}). The app will not track people until this file exists.`);
    continue;
  }
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  console.log('done');
}
console.log('MediaPipe assets ready in public/mediapipe');
