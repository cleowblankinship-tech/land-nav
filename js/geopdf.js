// Reads the map coordinates out of a GeoPDF (the kind government map stores publish)
// and turns them into a transform between PDF page points and UTM metres.
// Pure maths, so it is testable. Nothing here touches the network.

const num = (s) => s.trim().split(/\s+/).map(Number);

/**
 * Find the main georeferenced viewport in the raw PDF text (latin1).
 * -> { bbox:[x0,y0,x1,y1], lpts:[[u,v]x4], gpts:[[lat,lon]x4], name }
 * The main map is the viewport with coordinates and the largest area.
 */
export function findGeoreference(text) {
  const measures = new Map();
  // Anchor on each GPTS array and look backwards for the object it belongs to. (Matching whole
  // "obj ... endobj" spans goes wrong when binary stream data sits in front of the object.)
  const gre = /\/GPTS\s*\[([^\]]*)\]/g;
  let m;
  while ((m = gre.exec(text))) {
    const back = text.slice(Math.max(0, m.index - 3000), m.index);
    const ids = [...back.matchAll(/(\d+)\s+0\s+obj/g)];
    if (!ids.length) continue;
    const near = text.slice(Math.max(0, m.index - 600), m.index + 1500);
    const l = /\/LPTS\s*\[([^\]]*)\]/.exec(near);
    const gp = num(m[1]);
    const lp = l ? num(l[1]) : [];
    if (gp.length < 8 || lp.length < 8) continue;
    measures.set(ids[ids.length - 1][1], { gpts: [0, 2, 4, 6].map((i) => [gp[i], gp[i + 1]]), lpts: [0, 2, 4, 6].map((i) => [lp[i], lp[i + 1]]) });
  }
  const out = [];
  const vre = /<<\s*\/BBox\s*\[([^\]]*)\]\s*\/Measure\s+(\d+)\s+0\s+R([\s\S]*?)>>/g;
  while ((m = vre.exec(text))) {
    const me = measures.get(m[2]);
    const bbox = num(m[1]);
    if (!me || bbox.length !== 4) continue;
    const nm = /\/Name\s*\(([^)]*)\)/.exec(m[3]);
    out.push({ bbox, ...me, name: nm ? nm[1].replace(/[^\x20-\x7e]/g, '') : '', area: Math.abs((bbox[2] - bbox[0]) * (bbox[3] - bbox[1])) });
  }
  if (!out.length) return null;
  out.sort((a, b) => b.area - a.area);
  const { area, ...best } = out[0];
  return best;
}

/** Least squares affine fit: pairs of [[x,y],[X,Y]]. Returns [a,b,c,d,e,f] with X=ax+by+c, Y=dx+ey+f. */
export function fitAffine(pairs) {
  const det = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
  const solve = (idx) => {
    let sxx = 0, sxy = 0, sx = 0, syy = 0, sy = 0, n = 0, sxt = 0, syt = 0, st = 0;
    for (const [[x, y], out] of pairs) {
      const t = out[idx];
      sxx += x * x; sxy += x * y; sx += x; syy += y * y; sy += y; n++;
      sxt += x * t; syt += y * t; st += t;
    }
    const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], B = [sxt, syt, st];
    const D = det(A);
    return [0, 1, 2].map((k) => det(A.map((row, i) => row.map((v, j) => (j === k ? B[i] : v)))) / D);
  };
  return [...solve(0), ...solve(1)];
}

export const applyAffine = (m, x, y) => [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]];
export function invertAffine(m) {
  const det = m[0] * m[4] - m[1] * m[3];
  const a = m[4] / det, b = -m[1] / det, d = -m[3] / det, e = m[0] / det;
  return [a, b, -(a * m[2] + b * m[5]), d, e, -(d * m[2] + e * m[5])];
}

/**
 * Georeference: PDF page points <-> UTM metres (and lat/lon). proj4 is passed in.
 * -> { zone, def, residual, bounds:{xmin,xmax,ymin,ymax}, ptToEN, enToPt, ptToLatLon }
 */
export function makeGeoref(proj4, geo) {
  const [bx0, by0, bx1, by1] = geo.bbox;
  const meanLon = geo.gpts.reduce((s, p) => s + p[1], 0) / 4;
  const zone = Math.floor((meanLon + 180) / 6) + 1;
  const def = `+proj=utm +zone=${zone} +datum=WGS84 +units=m +no_defs`;
  const pairs = geo.gpts.map((g, i) => {
    const [u, v] = geo.lpts[i];
    const x = bx0 + u * (bx1 - bx0), y = by0 + v * (by1 - by0);
    return [[x, y], proj4('EPSG:4326', def, [g[1], g[0]])];
  });
  const A = fitAffine(pairs);
  const inv = invertAffine(A);
  const residual = Math.max(...pairs.map(([p, en]) => { const q = applyAffine(A, p[0], p[1]); return Math.hypot(q[0] - en[0], q[1] - en[1]); }));
  return {
    zone, def, residual,
    bounds: { xmin: Math.min(bx0, bx1), xmax: Math.max(bx0, bx1), ymin: Math.min(by0, by1), ymax: Math.max(by0, by1) },
    ptToEN: (x, y) => applyAffine(A, x, y),
    enToPt: (E, N) => applyAffine(inv, E, N),
    ptToLatLon: (x, y) => { const [E, N] = applyAffine(A, x, y); const [lon, lat] = proj4(def, 'EPSG:4326', [E, N]); return { lat, lon }; },
  };
}
