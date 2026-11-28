import test from 'node:test';
import assert from 'node:assert/strict';
import proj4 from 'proj4';
import { findGeoreference, fitAffine, applyAffine, invertAffine, makeGeoref } from '../js/geopdf.js';

// A made-up GeoPDF fragment in the same layout real ones use. Page is 600 x 800 points; the map frame
// starts at (50,750) top-left and ends at (550,150) bottom-right (note the flipped y in BBox).
const def = '+proj=utm +zone=13 +datum=WGS84 +units=m +no_defs';
const ll = (E, N) => { const [lon, lat] = proj4(def, 'EPSG:4326', [E, N]); return [lat, lon]; };
// a 20 km x 24 km map: 40 pt per km?  (500 pt wide = 20 km  => 40 m per pt)
const E0 = 520000, N0 = 4280000, W = 20000, H = 24000;
const corners = [ll(E0, N0), ll(E0, N0 + H), ll(E0 + W, N0 + H), ll(E0 + W, N0)]; // SW NW NE SE
const sample = `%PDF-1.7
5 0 obj <</Type/Page/VP[<</BBox[50 750 550 150]/Measure 7 0 R /Name(\xff\xfeM\x00a\x00p\x00)/Type/Viewport>><</BBox[10 10 40 30]/Measure 9 0 R /Name(Small)/Type/Viewport>>]>> endobj
6 0 obj <</Length 12>> stream
abc 5 0 obj <<xyz>>
endstream
endobj
7 0 obj
<</Bounds[ 0 1 0 0 1 0 1 1]/GPTS[ ${corners.map((c) => c.join(' ')).join(' ')}]/LPTS[ 0 1 0 0 1 0 1 1]/Subtype/GEO/Type/Measure>>
endobj
9 0 obj
<</GPTS[ 38.1 -105.3 38.2 -105.3 38.2 -105.2 38.1 -105.2]/LPTS[ 0 1 0 0 1 0 1 1]/Subtype/GEO/Type/Measure>>
endobj
`;

test('finds the main map viewport (largest) and its four corner coordinates', () => {
  const g = findGeoreference(sample);
  assert.deepEqual(g.bbox, [50, 750, 550, 150]);
  assert.equal(g.name, 'Map');
  assert.equal(g.gpts.length, 4);
  assert.ok(Math.abs(g.gpts[0][0] - corners[0][0]) < 1e-9);
  assert.equal(findGeoreference('%PDF-1.4 nothing here'), null);
});

test('georeference maps page points to the right UTM metres, flipped y included', () => {
  const g = makeGeoref(proj4, findGeoreference(sample));
  assert.equal(g.zone, 13);
  assert.ok(g.residual < 0.5, `residual ${g.residual}`);
  // LPTS (0,1) is the bottom-left of the frame: PDF y=150 (BBox lly=750 is v=0 => top). SW corner = (50, 150)
  const [E, N] = g.ptToEN(50, 150);
  assert.ok(Math.abs(E - E0) < 1 && Math.abs(N - N0) < 1, `${E},${N}`);
  const [E2, N2] = g.ptToEN(550, 750); // top right
  assert.ok(Math.abs(E2 - (E0 + W)) < 1 && Math.abs(N2 - (N0 + H)) < 1);
  // round trip through enToPt and lat/lon
  const [x, y] = g.enToPt(E0 + 10000, N0 + 12000);
  assert.ok(Math.abs(x - 300) < 0.05 && Math.abs(y - 450) < 0.05, `${x},${y}`);
  const p = g.ptToLatLon(300, 450);
  const [lon, lat] = proj4(def, 'EPSG:4326', [E0 + 10000, N0 + 12000]);
  assert.ok(Math.abs(p.lat - lat) < 1e-6 && Math.abs(p.lon - lon) < 1e-6);
  assert.deepEqual(g.bounds, { xmin: 50, xmax: 550, ymin: 150, ymax: 750 });
});

test('affine fit and inverse', () => {
  const m = [2, 0.1, 5, -0.1, 2, 7];
  const pairs = [[0, 0], [10, 0], [0, 10], [10, 10], [4, 6]].map(([x, y]) => [[x, y], applyAffine(m, x, y)]);
  const f = fitAffine(pairs);
  f.forEach((v, i) => assert.ok(Math.abs(v - m[i]) < 1e-9));
  const inv = invertAffine(m);
  const [x, y] = applyAffine(inv, ...applyAffine(m, 3, 4));
  assert.ok(Math.abs(x - 3) < 1e-9 && Math.abs(y - 4) < 1e-9);
});
