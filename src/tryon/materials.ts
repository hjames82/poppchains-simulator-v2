import * as THREE from 'three';
import { patchMaterial } from './occlusion';

export type MetalName = 'gold' | 'silver' | 'rose' | 'black' | 'white-gold';

const METALS: Record<MetalName, { color: string; roughness: number }> = {
  gold: { color: '#e9bd52', roughness: 0.26 },
  'white-gold': { color: '#d9d6cf', roughness: 0.26 },
  silver: { color: '#cfd2d8', roughness: 0.26 },
  rose: { color: '#e5a58c', roughness: 0.28 },
  black: { color: '#2a2a2c', roughness: 0.34 },
};

const cache = new Map<string, THREE.Material>();

export function metalMaterial(name: string | undefined): THREE.MeshStandardMaterial {
  const key = `metal:${name}`;
  if (!cache.has(key)) {
    const m = METALS[(name as MetalName) ?? 'gold'] ?? METALS.gold;
    cache.set(key, patchMaterial(new THREE.MeshStandardMaterial({ color: m.color, metalness: 1, roughness: m.roughness, envMapIntensity: 1 })));
  }
  return cache.get(key) as THREE.MeshStandardMaterial;
}

/** Faceted, very shiny material for iced/tennis stones. */
export function stoneMaterial(): THREE.MeshStandardMaterial {
  const key = 'stone';
  if (!cache.has(key)) {
    cache.set(
      key,
      patchMaterial(new THREE.MeshStandardMaterial({ color: '#ffffff', metalness: 1, roughness: 0.04, flatShading: true, envMapIntensity: 1.6 })),
    );
  }
  return cache.get(key) as THREE.MeshStandardMaterial;
}

/** Colored plastic / enamel, as used on printed Popp pendants. */
export function colorMaterial(color: string, roughness = 0.45, metalness = 0.05): THREE.MeshStandardMaterial {
  const key = `color:${color}:${roughness}:${metalness}`;
  if (!cache.has(key)) {
    cache.set(key, patchMaterial(new THREE.MeshStandardMaterial({ color, roughness, metalness })));
  }
  return cache.get(key) as THREE.MeshStandardMaterial;
}

/**
 * Matte 3D-printed plastic (Popp chains and pendants). Without a colour the
 * material is white so per-link colours (InstancedMesh.setColorAt) show true.
 */
export function plasticMaterial(color = '#ffffff'): THREE.MeshStandardMaterial {
  const key = `plastic:${color}`;
  if (!cache.has(key)) {
    // Printed PLA: soft sheen, no metal; a little sheen keeps it from looking flat.
    cache.set(key, patchMaterial(new THREE.MeshStandardMaterial({ color, roughness: 0.58, metalness: 0, envMapIntensity: 0.7 })));
  }
  return cache.get(key) as THREE.MeshStandardMaterial;
}

/** Soft dark copy drawn under jewelry so it sits on the body instead of floating. */
export function shadowMaterial(): THREE.MeshBasicMaterial {
  const key = 'shadow';
  if (!cache.has(key)) {
    cache.set(key, patchMaterial(new THREE.MeshBasicMaterial({ color: '#000000', opacity: 0.32, depthWrite: false })));
  }
  return cache.get(key) as THREE.MeshBasicMaterial;
}

const backCache = new Map<string, THREE.Material>();

/** Same look, but also hidden by skin: for chain pieces that wrap behind the neck. */
export function backVariant(mat: THREE.Material): THREE.Material {
  if (!backCache.has(mat.uuid)) {
    const clone = mat.clone();
    clone.onBeforeCompile = () => {};
    backCache.set(mat.uuid, patchMaterial(clone, true));
  }
  return backCache.get(mat.uuid)!;
}
