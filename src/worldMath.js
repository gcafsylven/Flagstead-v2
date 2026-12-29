// Shared coordinate conversion & smooth elevation sampling for Flagstead 3D (v2).
// Bridges our hex-staggered simulation grid (gx, gy, elevation) to Three.js world space (x, y, z).

export const CELL_X = 2.15;
export const CELL_Z = 1.86;
export const ELEV_Y = 0.62;
export const WATER_LEVEL = 0.14;

export function getMapOrigin(map) {
  return {
    ox: map.width * 0.5 * CELL_X,
    oz: map.height * 0.5 * CELL_Z,
  };
}

// Convert continuous or integer grid coords (gx, gy) to 3D world (x, z)
export function gridToXZ(map, gx, gy) {
  const { ox, oz } = getMapOrigin(map);
  const y0 = Math.max(0, Math.min(map.height - 1, Math.floor(gy)));
  const y1 = Math.min(map.height - 1, y0 + 1);
  const ty = Math.max(0, Math.min(1, gy - y0));
  const rowShift = ((y0 & 1) * 0.5) * (1 - ty) + ((y1 & 1) * 0.5) * ty;
  return {
    x: (gx + rowShift) * CELL_X - ox,
    z: gy * CELL_Z - oz,
  };
}

// Sample smooth bilinear elevation from simulation map at continuous grid (gx, gy)
export function sampleElevationGrid(map, gx, gy) {
  const fx = Math.max(0, Math.min(map.width - 1.001, gx));
  const fy = Math.max(0, Math.min(map.height - 1.001, gy));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(map.width - 1, x0 + 1);
  const y1 = Math.min(map.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const e00 = map.elevation[map.idx(x0, y0)];
  const e10 = map.elevation[map.idx(x1, y0)];
  const e01 = map.elevation[map.idx(x0, y1)];
  const e11 = map.elevation[map.idx(x1, y1)];

  const top = e00 * (1 - tx) + e10 * tx;
  const bot = e01 * (1 - tx) + e11 * tx;
  return top * (1 - ty) + bot * ty;
}

// Convert continuous or integer grid coords (gx, gy) to full 3D position (x, y, z)
export function gridTo3D(map, gx, gy, yOffset = 0) {
  const { x, z } = gridToXZ(map, gx, gy);
  const elev = sampleElevationGrid(map, gx, gy);
  return {
    x,
    y: elev * ELEV_Y + yOffset,
    z,
    elev,
  };
}

// Inverse conversion: 3D world (wx, wz) -> continuous grid (gx, gy)
export function worldToGridFloat(map, wx, wz) {
  const { ox, oz } = getMapOrigin(map);
  const gy = (wz + oz) / CELL_Z;
  const y0 = Math.max(0, Math.min(map.height - 1, Math.floor(gy)));
  const y1 = Math.min(map.height - 1, y0 + 1);
  const ty = Math.max(0, Math.min(1, gy - y0));
  const rowShift = ((y0 & 1) * 0.5) * (1 - ty) + ((y1 & 1) * 0.5) * ty;
  const gx = (wx + ox) / CELL_X - rowShift;
  return { gx, gy };
}

// Sample smooth terrain Y height directly from 3D world (wx, wz)
export function sampleHeight3D(map, wx, wz) {
  const { gx, gy } = worldToGridFloat(map, wx, wz);
  return sampleElevationGrid(map, gx, gy) * ELEV_Y;
}

// Nearest valid integer hex-staggered vertex for crisp raycast picking
export function worldToNearestGrid(map, wx, wz) {
  const { gx, gy } = worldToGridFloat(map, wx, wz);
  const ry = Math.max(0, Math.min(map.height - 1, Math.round(gy)));
  const { ox, oz } = getMapOrigin(map);
  let best = null;
  let bestD2 = Infinity;
  for (let dy = -1; dy <= 1; dy++) {
    const cy = ry + dy;
    if (cy < 0 || cy >= map.height) continue;
    const rowShift = (cy & 1) * 0.5;
    const rx = Math.round((wx + ox) / CELL_X - rowShift);
    for (let dx = -1; dx <= 1; dx++) {
      const cx = rx + dx;
      if (cx < 0 || cx >= map.width) continue;
      const px = (cx + rowShift) * CELL_X - ox;
      const pz = cy * CELL_Z - oz;
      const d2 = (px - wx) * (px - wx) + (pz - wz) * (pz - wz);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = { x: cx, y: cy, idx: map.idx(cx, cy), wx: px, wz: pz };
      }
    }
  }
  return best;
}

// Deterministic integer hash for organic 3D variation without grid patterns
export function hashInt(n) {
  return Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
}
