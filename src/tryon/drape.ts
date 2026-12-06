// Body-surface types used by the chain renderer. (The first app also builds a
// surface from iPhone LiDAR depth; this app has no depth camera, so chains lie flat.)
export interface SurfaceNormal {
  /** Unit normal in world axes (x right, y up, z toward the viewer). */
  x: number;
  y: number;
  z: number;
}

/** Returns the body surface normal at a world-pixel position, or null where there's no depth. */
export type SurfaceFn = (wx: number, wy: number) => SurfaceNormal | null;
