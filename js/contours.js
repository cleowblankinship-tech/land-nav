// Contour lines from an elevation model (marching squares). Pure maths, so it is
// testable: `elevation(lat, lon)` is any function returning metres (or NaN).

export const FT = 0.3048;

/**
 * bbox [s,w,n,e]; intervalM = contour interval in metres (12.192 for 40 ft).
 * Returns [{ level (m), index (bool: every 5th line), closed, pts:[[lat,lon],...] }].
 */
export function contoursFromElevation(elevation, bbox, { intervalM = 10, stepM = 10, smooth = 1, indexEvery = 5 } = {}) {
  const [s, w, n, e] = bbox;
  const midLat = (s + n) / 2;
  const mLat = 111195, mLon = 111195 * Math.cos((midLat * Math.PI) / 180);
  const nx = Math.max(2, Math.ceil(((e - w) * mLon) / stepM) + 1);
  const ny = Math.max(2, Math.ceil(((n - s) * mLat) / stepM) + 1);
  const dLon = (e - w) / (nx - 1), dLat = (n - s) / (ny - 1);
  const lonAt = (i) => w + i * dLon;
  const latAt = (j) => n - j * dLat;

  let z = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) z[j * nx + i] = elevation(latAt(j), lonAt(i));
  // light box blur(s) to remove 1 px staircase noise from the elevation tiles
  for (let pass = 0; pass < smooth; pass++) {
    const o = new Float32Array(z);
    for (let j = 1; j < ny - 1; j++) {
      for (let i = 1; i < nx - 1; i++) {
        let sum = 0, cnt = 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const v = z[(j + dj) * nx + i + di];
          if (!Number.isNaN(v)) { sum += v; cnt++; }
        }
        if (!Number.isNaN(z[j * nx + i]) && cnt) o[j * nx + i] = sum / cnt;
      }
    }
    z = o;
  }

  let zmin = Infinity, zmax = -Infinity;
  for (const v of z) if (!Number.isNaN(v)) { if (v < zmin) zmin = v; if (v > zmax) zmax = v; }
  if (!Number.isFinite(zmin)) return [];

  const out = [];
  const kMin = Math.ceil(zmin / intervalM), kMax = Math.floor(zmax / intervalM);
  // Edge ids: horizontal edge (i,j)-(i+1,j) => j*nx+i ; vertical edge (i,j)-(i,j+1) => H + j*nx+i
  const H = nx * ny;
  for (let k = kMin; k <= kMax; k++) {
    const L = k * intervalM;
    const adj = new Map(); // edge id -> [neighbour edge ids]
    const pos = new Map(); // edge id -> [lat, lon]
    const link = (a, b) => {
      (adj.get(a) ?? adj.set(a, []).get(a)).push(b);
      (adj.get(b) ?? adj.set(b, []).get(b)).push(a);
    };
    const hPoint = (i, j) => { // on edge (i,j)-(i+1,j)
      const id = j * nx + i;
      if (!pos.has(id)) { const a = z[j * nx + i], b = z[j * nx + i + 1]; const t = (L - a) / (b - a); pos.set(id, [latAt(j), lonAt(i + t)]); }
      return id;
    };
    const vPoint = (i, j) => { // on edge (i,j)-(i,j+1)
      const id = H + j * nx + i;
      if (!pos.has(id)) { const a = z[j * nx + i], b = z[(j + 1) * nx + i]; const t = (L - a) / (b - a); pos.set(id, [latAt(j + t), lonAt(i)]); }
      return id;
    };
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = z[j * nx + i], b = z[j * nx + i + 1], c = z[(j + 1) * nx + i + 1], d = z[(j + 1) * nx + i];
        if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c) || Number.isNaN(d)) continue;
        const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
        if (L < lo || L > hi) continue;
        const code = (a >= L ? 1 : 0) | (b >= L ? 2 : 0) | (c >= L ? 4 : 0) | (d >= L ? 8 : 0);
        if (code === 0 || code === 15) continue;
        const top = () => hPoint(i, j), bottom = () => hPoint(i, j + 1), left = () => vPoint(i, j), right = () => vPoint(i + 1, j);
        switch (code) {
          case 1: case 14: link(left(), top()); break;
          case 2: case 13: link(top(), right()); break;
          case 3: case 12: link(left(), right()); break;
          case 4: case 11: link(right(), bottom()); break;
          case 6: case 9: link(top(), bottom()); break;
          case 7: case 8: link(left(), bottom()); break;
          case 5: // a and c high
            if ((a + b + c + d) / 4 >= L) { link(top(), right()); link(bottom(), left()); } else { link(left(), top()); link(right(), bottom()); }
            break;
          case 10: // b and d high
            if ((a + b + c + d) / 4 >= L) { link(left(), top()); link(right(), bottom()); } else { link(top(), right()); link(bottom(), left()); }
            break;
          default: break;
        }
      }
    }
    // walk the edge graph into polylines
    const seen = new Set();
    const walk = (startId) => {
      const ids = [startId];
      seen.add(startId);
      let cur = startId, closed = false;
      for (;;) {
        const next = (adj.get(cur) ?? []).find((x) => !seen.has(x));
        if (next === undefined) {
          closed = (adj.get(cur) ?? []).includes(startId) && ids.length > 2;
          break;
        }
        seen.add(next);
        ids.push(next);
        cur = next;
      }
      return { ids, closed };
    };
    // open lines first (start at degree-1 nodes), then loops
    const starts = [...adj.keys()].sort((p, q) => (adj.get(p).length === 1 ? 0 : 1) - (adj.get(q).length === 1 ? 0 : 1));
    for (const id of starts) {
      if (seen.has(id)) continue;
      const { ids, closed } = walk(id);
      if (ids.length < 3) continue;
      const pts = ids.map((x) => pos.get(x));
      if (closed) pts.push(pts[0]);
      out.push({ level: L, index: k % indexEvery === 0, closed, pts });
    }
  }
  return out;
}

/** Spec for the interval picker: value -> {intervalM, unit}. */
export const INTERVALS = {
  '5m': { label: '5 m', intervalM: 5, unit: 'm' },
  '10m': { label: '10 m', intervalM: 10, unit: 'm' },
  '20m': { label: '20 m', intervalM: 20, unit: 'm' },
  '40ft': { label: '40 ft', intervalM: 40 * FT, unit: 'ft' },
};

/** Label text for a contour level in the chosen unit. */
export const levelLabel = (levelM, unit) => (unit === 'ft' ? Math.round(levelM / FT) : Math.round(levelM)).toLocaleString('en-US');
