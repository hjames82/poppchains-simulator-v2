export type Snap = { id: string; dataUrl: string; takenAt: number; filter: string };

/** Copies the filter canvas into a PNG data URL, mirrored to match the preview when asked. */
export function captureCanvas(canvas: HTMLCanvasElement, mirror: boolean): string {
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d')!;
  if (mirror) {
    ctx.translate(out.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(canvas, 0, 0);
  return out.toDataURL('image/jpeg', 0.92);
}

export function snapFileName(snap: Snap) {
  const d = new Date(snap.takenAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `popp-chains-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes()
  )}${pad(d.getSeconds())}.jpg`;
}

export function downloadSnap(snap: Snap) {
  const a = document.createElement('a');
  a.href = snap.dataUrl;
  a.download = snapFileName(snap);
  a.click();
}

export async function shareSnap(snap: Snap): Promise<boolean> {
  try {
    const blob = await (await fetch(snap.dataUrl)).blob();
    const file = new File([blob], snapFileName(snap), { type: 'image/jpeg' });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Popp Chains' });
      return true;
    }
  } catch {
    /* user cancelled or not supported */
  }
  return false;
}
