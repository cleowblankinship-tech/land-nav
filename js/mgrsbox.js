// Course area from MGRS grid squares: "EC1683" to "EC1979" means every 1 km square
// from the first through the second, both included. Pure maths; proj4 is passed in.
import { toPoint } from '../vendor/mgrs.js';

const RE = /^(?:(\d{1,2})([C-HJ-NP-X]))?([A-HJ-NP-Z]{2})(\d{2,10})$/;

/** Parse "EC1683", "13S EC 1683", "13SEC168830". Digits are split evenly into easting and northing. */
export function parseSquare(text, defaults = {}) {
  const clean = String(text).toUpperCase().replace(/[\s,.-]+/g, '');
  const m = RE.exec(clean);
  if (!m || m[4].length % 2) throw new Error(`Not a grid square: ${text}`);
  const zone = m[1] ? parseInt(m[1], 10) : defaults.zone;
  const band = m[2] ?? defaults.band;
  if (!zone || !band) throw new Error(`Add the zone, for example 13S ${m[3]}${m[4]}`);
  const half = m[4].length / 2;
  const res = 10 ** (5 - half); // metres per square: 4 digits = 1 km, 6 = 100 m, 8 = 10 m
  return { zone, band, letters: m[3], digits: m[4], half, res, text: `${m[3]}${m[4]}` };
}

const utmDef = (zone, band) => `+proj=utm +zone=${zone}${band < 'N' ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`;

/** Lower-left easting/northing (metres) of a parsed square. */
export function squareOrigin(proj4, sq) {
  const [lon, lat] = toPoint(`${sq.zone}${sq.band}${sq.letters}${sq.digits}`); // centre of the square
  const [E, N] = proj4('EPSG:4326', utmDef(sq.zone, sq.band), [lon, lat]);
  return { e: Math.round(E - sq.res / 2), n: Math.round(N - sq.res / 2) };
}

/**
 * The rectangle covering both squares (inclusive).
 * -> { ring:[{lat,lon}], widthM, heightM, label }
 */
export function boxFromSquares(proj4, aText, bText, defaults = {}) {
  const a = parseSquare(aText, defaults);
  const b = parseSquare(bText, defaults);
  if (a.zone !== b.zone || a.band !== b.band) throw new Error('Both squares must be in the same grid zone.');
  const oa = squareOrigin(proj4, a), ob = squareOrigin(proj4, b);
  const minE = Math.min(oa.e, ob.e), minN = Math.min(oa.n, ob.n);
  const maxE = Math.max(oa.e + a.res, ob.e + b.res), maxN = Math.max(oa.n + a.res, ob.n + b.res);
  const def = utmDef(a.zone, a.band);
  const inv = (E, N) => { const [lon, lat] = proj4(def, 'EPSG:4326', [E, N]); return { lat, lon }; };
  const ring = [];
  const step = 250; // straight in UTM, so add points along each edge
  for (let E = minE; E < maxE; E += step) ring.push(inv(E, minN));
  for (let N = minN; N < maxN; N += step) ring.push(inv(maxE, N));
  for (let E = maxE; E > minE; E -= step) ring.push(inv(E, maxN));
  for (let N = maxN; N > minN; N -= step) ring.push(inv(minE, N));
  return { ring, widthM: maxE - minE, heightM: maxN - minN, label: `${a.text} to ${b.text}`, zone: a.zone, band: a.band };
}
