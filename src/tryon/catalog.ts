import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { colorMaterial, metalMaterial, plasticMaterial } from './materials';
import { patchMaterial } from './occlusion';

export type ChainStyle = 'cuban' | 'rope' | 'box' | 'tennis' | 'bead' | 'figaro' | 'custom' | 'plastic-link';

export interface ChainItem {
  id: string;
  name: string;
  subtitle?: string;
  style: ChainStyle;
  metal?: string;
  /** Link width in millimetres (for "plastic-link": the length of one oval link). */
  widthMm: number;
  /** Plastic chains: link colours, repeated link by link (one colour or e.g. pink + black). */
  colors?: string[];
  defaultLengthIn?: number;
  /** Optional 3D model of ONE link; it is repeated along the chain (style "custom"). */
  linkModel?: string;
  /** Spacing between repeated links, as a multiple of widthMm (custom links only). */
  linkSpacing?: number;
  thumbnail?: string;
  /** Web shop page, shown as "Shop" on the photo's QR page. */
  shopUrl?: string;
}

export interface PendantPart {
  /** Path to a .glb, .gltf, .stl or .obj file, relative to public/. */
  file?: string;
  /**
   * Or a simple flat shape built here (a placeholder backing plate):
   * "circle", "shield" or "rounded" (rounded rectangle), sizeMm [w, h],
   * centred at centerMm, from z = zMm to zMm + depthMm (same units as the
   * other parts' model files, usually millimetres).
   */
  shape?: 'circle' | 'shield' | 'rounded';
  sizeMm?: [number, number];
  centerMm?: [number, number];
  zMm?: number;
  depthMm?: number;
  /** Solid color (hex) for STL/OBJ parts. */
  color?: string;
  /** Or a metal finish: gold, silver, rose, black, white-gold. */
  metal?: string;
  roughness?: number;
  /** Keep the materials stored inside a GLB instead of overriding them. */
  keepMaterials?: boolean;
}

export interface PendantItem {
  id: string;
  name: string;
  subtitle?: string;
  /** Largest dimension of the pendant face in inches. */
  sizeIn: number;
  parts: PendantPart[];
  /** Rotation applied to the model (degrees, XYZ) so its face points at the camera with the top up. */
  rotateDeg?: [number, number, number];
  /** Extra offset of the bail below the chain, in inches. */
  dropIn?: number;
  /** Bail ring metal; defaults to the chain's metal. */
  bailMetal?: string;
  /** Leave out the black "popp chains" back (for pendants modelled with their own back). */
  noBack?: boolean;
  thumbnail?: string;
  /** Web shop page, shown as "Shop" on the photo's QR page. */
  shopUrl?: string;
}

/** A ready-made combination (e.g. a team's colours): chain + pendant in one tap. */
export interface LookItem {
  id: string;
  name: string;
  subtitle?: string;
  chain: string;
  pendant?: string | null;
  lengthIn?: number;
  thumbnail?: string;
  /** Web shop page, shown as "Shop" on the photo's QR page. */
  shopUrl?: string;
}

export interface Catalog {
  looks: LookItem[];
  /** Name of the looks tab, e.g. "Teams" (default "Looks"). */
  looksLabel?: string;
  chains: ChainItem[];
  pendants: PendantItem[];
  lengthsIn: number[];
  /** Today's featured look: put on everyone who walks up (chain/pendant ids). */
  featured?: { look?: string; chain?: string; pendant?: string; lengthIn?: number };
}

export async function loadCatalog(): Promise<Catalog> {
  const res = await fetch(`${import.meta.env.BASE_URL}catalog.json`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Could not load catalog.json (${res.status})`);
  const data = (await res.json()) as Partial<Catalog>;
  return {
    looks: data.looks ?? [],
    looksLabel: data.looksLabel,
    chains: data.chains ?? [],
    pendants: data.pendants ?? [],
    lengthsIn: data.lengthsIn?.length ? data.lengthsIn : [18, 20, 22, 24],
    featured: data.featured,
  };
}

const gltfLoader = new GLTFLoader();
const stlLoader = new STLLoader();
const objLoader = new OBJLoader();
const rawCache = new Map<string, Promise<THREE.Object3D>>();

function loadRaw(file: string): Promise<THREE.Object3D> {
  const url = `${import.meta.env.BASE_URL}${file.replace(/^\//, '')}`;
  if (!rawCache.has(url)) {
    const ext = file.split('.').pop()?.toLowerCase();
    let p: Promise<THREE.Object3D>;
    if (ext === 'glb' || ext === 'gltf') p = gltfLoader.loadAsync(url).then((g) => g.scene);
    else if (ext === 'stl')
      p = stlLoader.loadAsync(url).then((geo) => {
        geo.computeVertexNormals();
        return new THREE.Mesh(geo, colorMaterial('#888888'));
      });
    else if (ext === 'obj') p = objLoader.loadAsync(url);
    else p = Promise.reject(new Error(`Unsupported model format: ${file}`));
    rawCache.set(url, p);
  }
  return rawCache.get(url) as Promise<THREE.Object3D>;
}

/** A flat backing plate (placeholder pendant body) built from a simple outline. */
function shapePart(part: PendantPart): THREE.Object3D {
  const [w, h] = part.sizeMm ?? [50, 50];
  const [cx, cy] = part.centerMm ?? [0, 0];
  const shape = new THREE.Shape();
  if (part.shape === 'circle') {
    shape.absellipse(0, 0, w / 2, h / 2, 0, Math.PI * 2, false, 0);
  } else if (part.shape === 'shield') {
    // Flat top with rounded corners, sides curving in to a point.
    const r = w * 0.12;
    shape.moveTo(-w / 2 + r, h / 2);
    shape.lineTo(w / 2 - r, h / 2);
    shape.quadraticCurveTo(w / 2, h / 2, w / 2, h / 2 - r);
    shape.lineTo(w / 2, h * 0.05);
    shape.bezierCurveTo(w / 2, -h * 0.25, w * 0.22, -h * 0.4, 0, -h / 2);
    shape.bezierCurveTo(-w * 0.22, -h * 0.4, -w / 2, -h * 0.25, -w / 2, h * 0.05);
    shape.lineTo(-w / 2, h / 2 - r);
    shape.quadraticCurveTo(-w / 2, h / 2, -w / 2 + r, h / 2);
  } else {
    const r = Math.min(w, h) * 0.18;
    shape.moveTo(-w / 2 + r, -h / 2);
    shape.lineTo(w / 2 - r, -h / 2);
    shape.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
    shape.lineTo(w / 2, h / 2 - r);
    shape.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
    shape.lineTo(-w / 2 + r, h / 2);
    shape.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
    shape.lineTo(-w / 2, -h / 2 + r);
    shape.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
  }
  const depth = part.depthMm ?? 3;
  const bevel = Math.min(depth * 0.3, 1.2);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: depth - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 32 });
  geo.translate(cx, cy, (part.zMm ?? 0) + bevel);
  return new THREE.Mesh(geo, colorMaterial('#888888'));
}

function applyPartMaterial(obj: THREE.Object3D, part: PendantPart) {
  if (part.keepMaterials) return;
  const mat = part.metal
    ? metalMaterial(part.metal)
    : part.roughness === undefined && !part.file
      ? plasticMaterial(part.color ?? '#222222')
      : colorMaterial(part.color ?? '#222222', part.roughness ?? 0.45);
  obj.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = mat;
  });
}

const pendantCache = new Map<string, Promise<THREE.Object3D>>();

let backLogo: THREE.Material | null = null;
/** White "popp chains" on a transparent background, for the back of pendants. */
function backLogoMaterial() {
  if (backLogo) return backLogo;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f4f4f4';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = '900 112px "Arial Black", Arial, sans-serif';
  g.fillText('popp', 256, 78);
  g.fillText('chains', 256, 182);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  backLogo = patchMaterial(new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.6, metalness: 0, alphaTest: 0.3 }));
  return backLogo;
}

/**
 * Real Popp pendants are black on the back with a white "popp chains" logo,
 * and often hang turned round. A flattened black copy sits behind the front,
 * with the logo on it facing backward (seen when the pendant turns).
 */
function addBackFace(out: THREE.Object3D) {
  out.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(out);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  const back = out.children[0].clone(true);
  const black = plasticMaterial('#121212');
  back.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = black;
  });
  const thin = Math.max(size.z * 0.25, 0.01);
  const wrap = new THREE.Group();
  wrap.add(back);
  // Flatten toward the back face, just behind the front parts.
  wrap.scale.set(1.0, 1.0, 0.25);
  wrap.position.z = box.min.z - 0.25 * box.max.z - 0.002;
  out.add(wrap);
  const w = Math.min(size.x, size.y) * 0.62;
  const logo = new THREE.Mesh(new THREE.PlaneGeometry(w, w / 2), backLogoMaterial());
  logo.rotation.y = Math.PI;
  logo.position.set(centre.x, centre.y, box.min.z - thin - 0.006);
  out.add(logo);
}

/**
 * Returns a normalized pendant: face toward +Z, top edge at y = 0 (where the
 * bail attaches), centered horizontally, and largest face dimension = 1 unit.
 * Each call returns a fresh clone that can be placed independently.
 */
export async function loadPendant(item: PendantItem): Promise<THREE.Object3D> {
  if (!pendantCache.has(item.id)) {
    pendantCache.set(
      item.id,
      (async () => {
        const group = new THREE.Group();
        const parts = await Promise.all(item.parts.map((p) => (p.shape ? Promise.resolve(shapePart(p)) : loadRaw(p.file ?? ''))));
        parts.forEach((raw, i) => {
          const obj = raw.clone(true);
          applyPartMaterial(obj, item.parts[i]);
          group.add(obj);
        });
        const [rx, ry, rz] = (item.rotateDeg ?? [0, 0, 0]).map(THREE.MathUtils.degToRad);
        group.rotation.set(rx, ry, rz);
        const holder = new THREE.Group();
        holder.add(group);
        holder.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(holder);
        const size = box.getSize(new THREE.Vector3());
        const scale = 1 / Math.max(size.x, size.y, 1e-6);
        const center = box.getCenter(new THREE.Vector3());
        group.position.set(-center.x, -box.max.y, -center.z);
        const out = new THREE.Group();
        holder.scale.setScalar(scale);
        out.add(holder);
        if (!item.noBack) addBackFace(out);
        return out;
      })(),
    );
  }
  const base = await (pendantCache.get(item.id) as Promise<THREE.Object3D>);
  return base.clone(true);
}

/** Loads a single custom chain link, normalized so its largest dimension = 1 along X. */
export async function loadLinkGeometry(file: string): Promise<THREE.BufferGeometry> {
  const raw = await loadRaw(file);
  let geo: THREE.BufferGeometry | null = null;
  raw.updateMatrixWorld(true);
  raw.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!geo && m.isMesh) geo = m.geometry.clone().applyMatrix4(m.matrixWorld);
  });
  if (!geo) throw new Error(`No mesh found in ${file}`);
  const g = geo as THREE.BufferGeometry;
  g.computeBoundingBox();
  const bb = g.boundingBox as THREE.Box3;
  const c = bb.getCenter(new THREE.Vector3());
  const s = bb.getSize(new THREE.Vector3());
  g.translate(-c.x, -c.y, -c.z);
  g.scale(1 / Math.max(s.x, s.y, s.z), 1 / Math.max(s.x, s.y, s.z), 1 / Math.max(s.x, s.y, s.z));
  g.computeVertexNormals();
  return g;
}
